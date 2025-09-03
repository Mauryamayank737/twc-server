import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  TransactionMethod,
  TransactionStatus,
} from 'src/enums/transaction.enum';
import {
  Transaction,
  TransactionDocument,
} from 'src/schema/transaction.schema';
import { User, UserDocument } from 'src/schema/user.schema';
import { Wallet, WalletDocument } from 'src/schema/wallet.schema';
import Stripe from 'stripe';

@Injectable()
export class TransactionService {
  private stripe: Stripe;
  constructor(
    private readonly configService: ConfigService,
    @InjectModel(Transaction.name)
    private readonly transactionModel: Model<TransactionDocument>,
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    @InjectModel(Wallet.name)
    private readonly walletModel: Model<WalletDocument>,
  ) {
    this.stripe = new Stripe(
      this.configService.get<string>('STRIPE_SECRET_KEY')!,
      {},
    );
  }

  async createCheckoutSession(
    successUrl: string,
    cancelUrl: string,
    totalAmount: number,
    userId: Types.ObjectId,
  ) {
    const user = await this.userModel.findById(userId);
    if (!user) throw new Error('User not found');

    const walletId = user.walletId;
    if (!walletId) throw new Error('User wallet not found');

    const amountInCents = Math.round(totalAmount * 100);

    const session = await this.stripe.checkout.sessions.create({
      line_items: [
        {
          price_data: {
            currency: 'inr',
            unit_amount: amountInCents,
            product_data: { name: 'Wallet Top-up' },
          },
          quantity: 1,
        },
      ],
      mode: 'payment',
      success_url: successUrl,
      cancel_url: cancelUrl,
      metadata: {
        walletId: walletId.toString(),
        userId: userId.toString(),
      },
    });

    const transaction = await this.transactionModel.create({
      userId,
      walletId,
      amount: totalAmount,
      currency: 'INR',
      status: TransactionStatus.PENDING,
      checkoutSessionId: session.id,
      transactionId:
        typeof session.payment_intent === 'string'
          ? session.payment_intent
          : undefined,
      transactionMethod: TransactionMethod.CARD,
    });

    await this.walletModel.findByIdAndUpdate(walletId, {
      $push: { transactions: transaction._id },
    });

    return session.url;
  }

  async handleWebhook(rawBody: Buffer, sig: string) {
    let event: Stripe.Event;

    try {
      event = this.stripe.webhooks.constructEvent(
        rawBody,
        sig,
        this.configService.get<string>('STRIPE_WEBHOOK_ENDPOINT_SECRET')!,
      );
    } catch (err: any) {
      console.error('Webhook signature verification failed:', err?.message);
      throw new BadRequestException(`Webhook error: ${err?.message}`);
    }

    try {
      switch (event.type) {
        case 'checkout.session.completed': {
          const session = event.data.object as Stripe.Checkout.Session;

          const fullSession = await this.stripe.checkout.sessions.retrieve(
            session.id,
            { expand: ['payment_intent'] },
          );

          const walletId = fullSession.metadata?.walletId;
          const paymentIntent = fullSession.payment_intent as Stripe.PaymentIntent | null;

          if (!walletId) break;

          const transaction = await this.transactionModel.findOneAndUpdate(
            { checkoutSessionId: session.id },
            {
              status: TransactionStatus.SUCCESS,
              transactionId: paymentIntent?.id ?? undefined,
            },
            { new: true },
          );

          if (transaction) {
            await this.walletModel.findByIdAndUpdate(walletId, {
              $inc: { amount: transaction.amount },
              $push: {transations: transaction._id },
              lastTransactionAmount: transaction.amount,
              lastTransactionId: transaction._id,
            });
          }

          break;
        }

        case 'payment_intent.payment_failed': {
          const pi = event.data.object as Stripe.PaymentIntent;

          await this.transactionModel.findOneAndUpdate(
            { transactionId: pi.id },
            { status: TransactionStatus.FAILED },
          );
          break;
        }

        default:
          break;
      }

      return { received: true };
    } catch (error: any) {
      console.error('Webhook handling error:', error?.message);
      throw new BadRequestException(`Webhook error: ${error?.message}`);
    }
  }
}

import {
  Body,
  Controller,
  Post,
  Req,
  Res,
  Headers,
  HttpCode,
} from '@nestjs/common';
import { TransactionService } from './transaction.service';
import { Request, Response } from 'express';
import { Types } from 'mongoose';

@Controller('transaction')
export class TransactionController {
  constructor(private readonly transactionService: TransactionService) {}

  @Post('checkout')
  async createCheckout(
    @Body()
    body: {
      successUrl: string;
      cancelUrl: string;
      amount: number;
      userId: string;
    },
  ) {
    return this.transactionService.createCheckoutSession(
      body.successUrl,
      body.cancelUrl,
      body.amount,
      new Types.ObjectId(body.userId),
    );
  }

  @Post('webhook')
  @HttpCode(200) 
  async handleWebhook(
    @Req() req: Request,
    @Res() res: Response,
    @Headers('stripe-signature') sig: string,
  ) {
    try {
      const rawBody = (req as any).body as Buffer;
      await this.transactionService.handleWebhook(rawBody, sig);
      res.json({ received: true });
    } catch (err: any) {
      console.error('Webhook error:', err?.message);
      res.status(400).send(`Webhook Error: ${err?.message}`);
    }
  }
}

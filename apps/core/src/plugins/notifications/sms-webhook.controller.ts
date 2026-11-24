import { Body, Controller, Param, Post, Res } from '@nestjs/common';
import { Allow, Logger, Permission } from '@vendure/core';
import { loggerCtx, SMS_ROUTE } from './constants';
import { SmsService } from './sms.service';

interface WebhookResponse {
    status(code: number): WebhookResponse;
    json(body: unknown): void;
}

/**
 * SMS delivery reports (phase 23): `POST <STOREFRONT_URL>/bd-sms/delivery-report/<secret>`. Public
 * by nature: the unguessable secret in the address (SMS_WEBHOOK_SECRET) is the check. Alpha SMS has
 * not confirmed a callback yet, so the status check every few minutes is the main path.
 */
@Controller(SMS_ROUTE)
export class SmsWebhookController {
    constructor(private sms: SmsService) {}

    @Post('delivery-report/:secret')
    @Allow(Permission.Public)
    async deliveryReport(
        @Param('secret') secret: string,
        @Body() body: unknown,
        @Res() res: WebhookResponse,
    ) {
        let status = 500;
        try {
            ({ status } = await this.sms.webhook(String(secret).slice(0, 200), body));
        } catch (error) {
            Logger.error(`SMS delivery report failed: ${String(error)}`, loggerCtx);
        }
        res.status(status).json({ status: status === 200 ? 'success' : 'error' });
    }
}

import { isPlaceholderEmail } from '@ecommbd/shared';
import { Inject, Injectable } from '@nestjs/common';
import { Logger } from '@vendure/core';
import { NodemailerEmailSender } from '@vendure/email-plugin';
import { loggerCtx, NOTIFICATIONS_PLUGIN_OPTIONS } from './constants';
import type { NotificationsPluginOptions } from './types';

export type TestEmailError = 'invalid' | 'placeholder' | 'notConfigured' | 'failed';

const TEXT = {
    bn: {
        subject: 'পরীক্ষামূলক ইমেইল',
        body: 'এটি একটি পরীক্ষামূলক ইমেইল। আপনার দোকানের ইমেইল ঠিকমতো যাচ্ছে।',
    },
    en: { subject: 'Test email', body: 'This is a test email. Email from your store is working.' },
};

/**
 * "Send a test email" (Settings → SMS, phase 23): one fixed email through the same SMTP settings
 * as staff invites and password resets, sent while staff wait so a wrong password or host shows at
 * once. Never to a phone-only customer's placeholder address.
 */
@Injectable()
export class TestEmailService {
    private readonly sender = new NodemailerEmailSender();

    constructor(@Inject(NOTIFICATIONS_PLUGIN_OPTIONS) private options: NotificationsPluginOptions) {}

    async send(to: string, language: 'bn' | 'en'): Promise<TestEmailError | null> {
        const recipient = String(to ?? '').trim();
        if (recipient.length > 254 || !/^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(recipient))
            return 'invalid';
        if (isPlaceholderEmail(recipient)) return 'placeholder';
        const email = this.options.email;
        if (!email) return 'notConfigured';
        const text = TEXT[language];
        try {
            await this.sender.send(
                {
                    from: email.from,
                    recipient,
                    subject: text.subject,
                    body: `<p>${text.body}</p>`,
                    text: text.body,
                    attachments: [],
                },
                email.transport,
            );
            return null;
        } catch (error) {
            // The error's code only: its message can carry the address.
            const code = (error as { code?: unknown; name?: unknown }).code ?? (error as Error).name;
            Logger.warn(`The test email could not be sent (${String(code)})`, loggerCtx);
            return 'failed';
        }
    }
}

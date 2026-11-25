import { formatTaka } from '@ecommbd/shared/money';
import { formatBdPhone } from '@ecommbd/shared/phone';
import { formatDhaka } from '@ecommbd/shared/time';
import { useMemo } from 'react';
import { useI18n } from './i18n';

/**
 * A phone number as staff read it (01712-345678). Roles without ReadCustomerContact get it masked
 * by the server (`01******678`, phase 24): that is shown as it came, stars and all.
 */
export function displayPhone(phone: string | null | undefined): string {
    if (!phone) return '';
    return phone.includes('*') ? phone : formatBdPhone(phone);
}

/**
 * Money, dates and numbers in the admin's language: Bangla digits in the Bangla admin, dates in
 * Dhaka time. Phone numbers keep Latin digits everywhere, because staff dial and copy them.
 */
export function useFormat() {
    const { language } = useI18n();
    return useMemo(() => {
        const banglaDigits = language === 'bn';
        return {
            money: (minor: number) => formatTaka(minor, { banglaDigits }),
            date: (iso: string | null | undefined) =>
                iso ? formatDhaka(new Date(iso), { banglaDigits }) : '',
            dateTime: (iso: string | null | undefined) =>
                iso ? formatDhaka(new Date(iso), { banglaDigits, withTime: true }) : '',
            phone: displayPhone,
        };
    }, [language]);
}

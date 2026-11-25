import { type RequestContext } from '@vendure/core';
import { describe, expect, it } from 'vitest';
import { canSeeContacts, hideEmail, hidePhone } from '../../src/plugins/bd-core';
import { wrapPhoneCustomFields } from '../../src/plugins/bd-core/contact/contact-mask.apollo';
import { ASSIGNABLE_PERMISSIONS } from '../../src/plugins/bd-staff';
import { normalizeStaffUsername } from '../../src/plugins/bd-staff-auth';

/** Staff management's pure parts (roadmap phase 24, part B). */

const ctxWith = (apiType: 'admin' | 'shop', permissions: string[]) =>
    ({
        apiType,
        userHasPermissions: (wanted: string[]) => wanted.some(permission => permissions.includes(permission)),
    }) as unknown as RequestContext;
const packer = ctxWith('admin', ['ReadOrder', 'PackOrder']);
const orderStaff = ctxWith('admin', ['ReadOrder', 'ReadCustomerContact']);
const shopper = ctxWith('shop', []);

describe('customer contacts for staff without ReadCustomerContact', () => {
    it('masks phone numbers, keeping the operator and the last three digits', () => {
        expect(hidePhone(packer, '+8801712345678')).toBe('01******678');
        expect(hidePhone(orderStaff, '+8801712345678')).toBe('+8801712345678');
        expect(hidePhone(packer, null)).toBeNull();
        expect(hidePhone(packer, '')).toBe('');
    });

    it('masks emails, and hides a placeholder address whole (it holds the phone number)', () => {
        expect(hideEmail(packer, 'rahim@example.com')).toBe('r***@example.com');
        expect(hideEmail(packer, '8801712345678@phone.invalid')).toBe('***');
        expect(hideEmail(orderStaff, 'rahim@example.com')).toBe('rahim@example.com');
    });

    it('never touches the Shop API: a shopper sees their own number', () => {
        expect(canSeeContacts(shopper)).toBe(true);
        expect(hidePhone(shopper, '+8801712345678')).toBe('+8801712345678');
    });

    it('wraps the phone custom fields of the finished schema, and only those', async () => {
        const fields: Record<string, { resolve?: (...args: never[]) => unknown }> = {
            phone: { resolve: (source: { phone: string }) => source.phone },
            alternatePhone: {},
            smsOptOut: {},
        };
        wrapPhoneCustomFields({
            getType: name => (name === 'CustomerCustomFields' ? { getFields: () => fields } : undefined),
        });
        expect(fields.smsOptOut!.resolve).toBeUndefined();
        expect(fields.phone!.resolve).toBeTypeOf('function');
        expect(fields.alternatePhone!.resolve).toBeTypeOf('function');
    });
});

describe('a staff sign-in name', () => {
    it('is the mobile number in E.164, however it was typed', () => {
        expect(normalizeStaffUsername('01712345678')).toBe('+8801712345678');
        expect(normalizeStaffUsername('+880 1712-345678')).toBe('+8801712345678');
        expect(normalizeStaffUsername('০১৭১২৩৪৫৬৭৮')).toBe('+8801712345678');
    });

    it('is left alone when it is an email address or anything else', () => {
        expect(normalizeStaffUsername('Rahim@Example.com')).toBe('Rahim@Example.com');
        expect(normalizeStaffUsername('superadmin')).toBe('superadmin');
        expect(normalizeStaffUsername('12345')).toBe('12345');
    });
});

describe('what a custom role can be made of', () => {
    const all = ASSIGNABLE_PERMISSIONS.flatMap(group => group.permissions);

    it('never includes support-level permissions', () => {
        for (const never of [
            'SuperAdmin',
            'CreateAdministrator',
            'UpdateAdministrator',
            'DeleteAdministrator',
            'CreateChannel',
            'UpdateChannel',
            'UpdateGlobalSettings',
            'RunMigration',
        ]) {
            expect(all).not.toContain(never);
        }
        expect(new Set(all).size).toBe(all.length);
    });

    it('keeps staff management and exports for owners to give', () => {
        const ownerOnly = ASSIGNABLE_PERMISSIONS.filter(group => group.ownerOnly).flatMap(
            group => group.permissions,
        );
        expect(ownerOnly).toEqual(expect.arrayContaining(['ManageStaff', 'ExportData']));
    });
});

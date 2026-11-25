import { describe, expect, it } from 'vitest';
import { displayPhone } from './format';

describe('displayPhone', () => {
    it('formats a full number for reading', () => {
        expect(displayPhone('+8801712345678')).toBe('01712-345678');
        expect(displayPhone(null)).toBe('');
    });

    it('shows a masked number as the server sent it (roles without customer contacts)', () => {
        expect(displayPhone('01******678')).toBe('01******678');
    });
});

import { describe, expect, it } from 'vitest';
import { findDistrictByName, findThanaByName, matchAddress, tidyStreet } from './address-match';
import { findById } from './geo';

/** "Dhaka / Mirpur" for an answer, so a failing test says which places it got. */
const places = (text: string, hints?: Parameters<typeof matchAddress>[1]) => {
    const match = matchAddress(text, hints);
    return match
        ? `${findById(match.districtId)?.en} / ${match.thanaId ? findById(match.thanaId)?.en : '-'}`
        : null;
};

describe('matchAddress', () => {
    it.each([
        ['House 12, Road 5, Mirpur-10, Dhaka', 'Dhaka / Mirpur'],
        ['Savar, Dhaka', 'Dhaka / Savar'],
        ['kushtia sadar', 'Kushtia / Kushtia Sadar'],
        ['Sadar, Kushtia', 'Kushtia / Kushtia Sadar'],
        ['Flat 3B, House 45, Dhanmondi 27, Dhaka-1209', 'Dhaka / Dhanmondi'],
        ['Hathazari, Chittagong', 'Chattogram / Hathazari'],
        ['Chittagong, agrabad', 'Chattogram / Double Mooring'],
        ['Bhaluka bazar, near Pilot school, Bhaluka, Mymensingh', 'Mymensingh / Bhaluka'],
        ['Dhaka-Mymensingh highway, Bhaluka', 'Mymensingh / Bhaluka'],
        ['Village: Char Bhadrasan, Upazila: Char Bhadrasan, District: Faridpur', 'Faridpur / Char Bhadrasan'],
        ['Plot 15, Road 3, Block B, Bashundhara R/A, Dhaka', 'Dhaka / Vatara'],
        ['Mugda para, Dhaka', 'Dhaka / Mugda'],
    ])('reads %s', (text, expected) => {
        expect(places(text)).toBe(expected);
    });

    it('reads Bangla script, Bangla digits and Bangla case endings', () => {
        expect(places('বাসা ১২, রোড ৫, মিরপুর ১০, ঢাকা')).toBe('Dhaka / Mirpur');
        expect(places('ঢাকার মোহাম্মদপুরে')).toBe('Dhaka / Mohammadpur');
        expect(places('গ্রাম: চরপাড়া, ডাকঘর: ত্রিশাল, উপজেলা: ত্রিশাল, জেলা: ময়মনসিংহ')).toBe(
            'Mymensingh / Trishal',
        );
        expect(places('ঢাকাতে খিলগাঁও')).toBe('Dhaka / Khilgaon');
        expect(places('রংপুর সদর, রংপুর')).toBe('Rangpur / Rangpur Sadar');
    });

    it('reads Banglish and misspelt names, with less confidence', () => {
        const jatrabari = matchAddress('Jattrabari, Dhaka')!;
        expect(places('Jattrabari, Dhaka')).toBe('Dhaka / Jatrabari');
        expect(jatrabari.confidence).toBe('medium');
        expect(jatrabari.reasons).toEqual(['districtNamed', 'thanaSpelling']);
        expect(places('Gajipur, Kaliakoir')).toBe('Gazipur / Kaliakair');
        expect(matchAddress('Gajipur, Kaliakoir')!.reasons).toEqual(['districtSpelling', 'thanaSpelling']);
        expect(places('Kalabagn, Dhaka')).toBe('Dhaka / Kalabagan');
        expect(places('Netrokona, Mohongonj')).toBe('Netrokona / Mohanganj');
        expect(places('জিনজিরা, কেরানীগঞ্জ, ঢাকা')).toBe('Dhaka / Keraniganj');
        // Two letters off in a long name.
        expect(places('Chandanaiss, Chattogram')).toBe('Chattogram / Chandanaish');
    });

    it('is sure only when the district and thana are both written exactly', () => {
        expect(matchAddress('House 12, Road 5, Mirpur-10, Dhaka')).toEqual({
            districtId: 'BD3026',
            thanaId: 'BD3026M26',
            street: 'House 12, Road 5, Mirpur-10',
            confidence: 'high',
            reasons: ['districtNamed', 'thanaNamed'],
        });
    });

    it('finds the district from a thana that only one district has', () => {
        const match = matchAddress('near Baitul Aman mosque, Jatrabari')!;
        expect(places('near Baitul Aman mosque, Jatrabari')).toBe('Dhaka / Jatrabari');
        expect(match.confidence).toBe('medium');
        expect(match.reasons).toEqual(['districtFromThana', 'thanaNamed']);
        expect(match.street).toBe('near Baitul Aman mosque');
        // A thana that carries its district's name ("Comilla Sadar") names the district too.
        expect(matchAddress('comilla sadar')).toMatchObject({
            districtId: 'BD2019',
            confidence: 'high',
            reasons: ['districtNamed', 'thanaNamed'],
        });
        // Misspelt, without a district: only a guess.
        expect(matchAddress('Srimongol')).toMatchObject({ districtId: 'BD6058', confidence: 'low' });
    });

    it('guesses a city area for a name several districts share, with low confidence', () => {
        const match = matchAddress('mohammadpur')!;
        expect(places('mohammadpur')).toBe('Dhaka / Mohammadpur');
        expect(match.confidence).toBe('low');
        expect(match.reasons).toEqual(['districtFromThana', 'thanaInSeveralDistricts', 'thanaNamed']);
        // Two upazilas of the same name: the later written wins the tie, then the lower ID.
        expect(places('Kaliganj')).toBe('Gazipur / Kaliganj');
        // With the district, it's certain.
        expect(places('Mohammadpur, Magura')).toBe('Magura / Mohammadpur');
        expect(places('Mirpur, Kushtia')).toBe('Kushtia / Mirpur');
        expect(matchAddress('Mirpur, Kushtia')!.confidence).toBe('high');
    });

    it('takes the later of several thanas of one district, and says there were several', () => {
        const match = matchAddress('Mirpur 11, Pallabi, Dhaka')!;
        expect(places('Mirpur 11, Pallabi, Dhaka')).toBe('Dhaka / Pallabi');
        expect(match.confidence).toBe('medium');
        expect(match.reasons).toContain('severalThanas');
        // "Uttara" is both Uttara East and West.
        expect(matchAddress('Uttara sector 7, Dhaka')!.reasons).toContain('severalThanas');
    });

    it('trusts a road named after a place less than the place itself', () => {
        expect(places('102 Green Road, Mirpur Road, Kalabagan, Dhaka')).toBe('Dhaka / Kalabagan');
        expect(matchAddress('102 Green Road, Mirpur Road, Kalabagan, Dhaka')!.confidence).toBe('high');
        const road = matchAddress('Mirpur road, Dhaka 1205')!;
        expect(road.confidence).toBe('medium');
        // "Road 27" is a number, not a road name: Dhanmondi is the place.
        expect(matchAddress('Dhanmondi road 27, Dhaka')!.confidence).toBe('high');
    });

    it('says when only the district is clear', () => {
        expect(matchAddress('Banasree, Block C, Dhaka')).toEqual({
            districtId: 'BD3026',
            thanaId: null,
            street: 'Banasree, Block C',
            confidence: 'low',
            reasons: ['districtNamed', 'noThana'],
        });
        // A district without a Sadar upazila: "Sadar" finds nothing.
        expect(places('Dhaka sadar')).toBe('Dhaka / -');
    });

    it('keeps a district word apart from a thana of the same name', () => {
        expect(places('Sherpur')).toBe('Sherpur / -');
        expect(places('Sherpur, Bogura')).toBe('Bogura / Sherpur');
    });

    it('moves to the district of a thana written with another district ("Tongi, Dhaka")', () => {
        expect(matchAddress('Tongi, Dhaka')).toEqual({
            districtId: 'BD3033',
            thanaId: 'BD30330030',
            street: 'Tongi, Dhaka',
            confidence: 'low',
            reasons: ['districtFromThana', 'districtConflict', 'thanaNamed'],
        });
        // The same when the district came with the order.
        expect(matchAddress('Tongi bazar', { district: 'BD3026' })).toMatchObject({
            districtId: 'BD3033',
            confidence: 'low',
        });
        // Two other districts: no move.
        expect(places('Kotwali, Bandar, Dhaka')).toBe('Dhaka / Kotwali');
    });

    it('uses hints: the district given with the address, and a place typed in its own box', () => {
        expect(matchAddress('house 5', { district: 'BD3026', city: 'Mirpur 10' })).toEqual({
            districtId: 'BD3026',
            thanaId: 'BD3026M26',
            street: 'house 5',
            confidence: 'high',
            reasons: ['districtGiven', 'thanaNamed'],
        });
        expect(places('road 3', { district: 'Chittagong' })).toBe('Chattogram / -');
        expect(places('road 3', { district: 'Chitagong' })).toBe('Chattogram / -');
        // A district name that matches nothing is no hint.
        expect(places('Savar', { district: 'Atlantis' })).toBe('Dhaka / Savar');
        // A misspelt thana in the given district.
        expect(matchAddress('Kaliakoir', { district: 'Gazipur' })).toMatchObject({ confidence: 'medium' });
    });

    it('weighs several districts: one with a thana written, then exact over misspelt, then the later', () => {
        expect(places('Dhaka road, Kushtia')).toBe('Kushtia / -');
        expect(places('Comila, Dhaka')).toBe('Dhaka / -');
        expect(places('Dhaka, Comila')).toBe('Dhaka / -');
        // A name never runs from the address into the hint.
        expect(places('Khilgaon', { city: 'Dhaka' })).toBe('Dhaka / Khilgaon');
    });

    it('returns null when no place is written', () => {
        expect(matchAddress('House 12, Road 5, near the mosque')).toBeNull();
        expect(matchAddress('\u200C')).toBeNull();
        expect(matchAddress('')).toBeNull();
        expect(matchAddress('১২৩৪')).toBeNull();
    });
});

describe('tidyStreet', () => {
    it('cleans spaces and commas', () => {
        expect(tidyStreet('  House 12 ,,  Road 5 ,  Mirpur-10  ')).toBe('House 12, Road 5, Mirpur-10');
        expect(tidyStreet('- House 5\u200B, Road 3 -')).toBe('House 5, Road 3');
    });

    it('drops place words and postcodes at the end once the place is matched', () => {
        expect(matchAddress('House 20, Road 3, Mohammadpur Thana, Dhaka-1207, Bangladesh')!.street).toBe(
            'House 20, Road 3',
        );
        expect(matchAddress('Rajshahi 6000, Paba, House 4')!.street).toBe('Rajshahi 6000, Paba, House 4');
        expect(tidyStreet('House 3, Road 2, Bangladesh')).toBe('House 3, Road 2');
        // A number that isn't next to a place name stays.
        expect(tidyStreet('Road 1207')).toBe('Road 1207');
    });

    it('keeps the whole line when nothing else would be left', () => {
        expect(matchAddress('Savar, Dhaka')!.street).toBe('Savar, Dhaka');
        expect(tidyStreet('Bangladesh')).toBe('Bangladesh');
    });
});

describe('findDistrictByName and findThanaByName', () => {
    it('find places by ID, name, Bangla name, alias and spelling', () => {
        expect(findDistrictByName('BD3026')?.en).toBe('Dhaka');
        expect(findDistrictByName('ঢাকা')?.en).toBe('Dhaka');
        expect(findDistrictByName('Jessore')?.en).toBe('Jashore');
        expect(findDistrictByName('Narayangonj')?.en).toBe('Narayanganj');
        expect(findDistrictByName('')).toBeUndefined();
        expect(findDistrictByName('Gotham')).toBeUndefined();
        expect(findThanaByName('BD3026', 'Mirpur')?.id).toBe('BD3026M26');
        expect(findThanaByName('BD3026', 'Jattrabari')?.en).toBe('Jatrabari');
        expect(findThanaByName('BD3026', 'Savar')?.en).toBe('Savar');
        // Uttara is two thanas; Kotwali is not in Gazipur; nothing to find in nothing.
        expect(findThanaByName('BD3026', 'Uttara')).toBeUndefined();
        expect(findThanaByName('BD3033', 'Kotwali')).toBeUndefined();
        expect(findThanaByName('BD3026', '  ')).toBeUndefined();
    });
});

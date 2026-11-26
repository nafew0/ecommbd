/**
 * The product page's choice for two or more kinds of variation (roadmap phase 29), e.g. size and
 * colour. The page works without it: one radio group per kind, and the cart finds the variation
 * from the choices. With it, a combination that isn't sold or is out of stock can't be picked (its
 * option says why), the price follows the choice, and a choice that leaves no variation moves the
 * other kinds to one that exists.
 */

interface Combination {
    /** The option ID of each kind, in the page's order. */
    o: string[];
    /** The price, formatted. */
    p: string;
    /** Out of stock. */
    out: boolean;
}

export function enhanceKindPicker(form: HTMLFormElement) {
    const picker = form.querySelector<HTMLElement>('[data-kind-picker]');
    if (!picker) return;
    let combinations: Combination[];
    try {
        combinations = JSON.parse(picker.dataset.combinations ?? '[]') as Combination[];
    } catch {
        return;
    }
    const kinds = [...picker.querySelectorAll<HTMLFieldSetElement>('fieldset[data-kind]')];
    const inputs = (kind: HTMLFieldSetElement) => [
        ...kind.querySelectorAll<HTMLInputElement>('input[type="radio"]'),
    ];
    const price = document.querySelector<HTMLElement>('.price-large .price-now');
    const buttons = form.querySelectorAll<HTMLButtonElement>('button[name="intent"]');
    const find = (choice: string[]) =>
        combinations.find(item => item.o.every((id, index) => id === choice[index]));
    const sold = (choice: string[]) => {
        const found = find(choice);
        return !!found && !found.out;
    };
    const chosen = () => kinds.map(kind => inputs(kind).find(input => input.checked)?.value ?? '');

    const update = (changed: number) => {
        const choice = chosen();
        // Nothing sold with this choice: move the other kinds to the first that is.
        if (!sold(choice)) {
            for (const [index, kind] of kinds.entries()) {
                if (index === changed) continue;
                const fits = inputs(kind).find(input =>
                    sold(choice.map((id, at) => (at === index ? input.value : id))),
                );
                if (fits) {
                    fits.checked = true;
                    choice[index] = fits.value;
                    break;
                }
            }
        }
        for (const [index, kind] of kinds.entries()) {
            for (const input of inputs(kind)) {
                const found = find(choice.map((id, at) => (at === index ? input.value : id)));
                const reason = !found ? picker.dataset.notSold : found.out ? picker.dataset.soldOut : '';
                const label = input.closest('label');
                input.disabled = !!reason && !input.checked;
                label?.classList.toggle('is-out', !!reason);
                const note = label?.querySelector('[data-note]');
                if (note) note.textContent = reason ?? '';
                if (input.checked) {
                    const shown = kind.querySelector('[data-chosen]');
                    if (shown) shown.textContent = label?.querySelector('[data-name]')?.textContent ?? '';
                }
            }
        }
        const current = find(choice);
        if (current && price) price.textContent = current.p;
        const ok = !!current && !current.out;
        for (const button of buttons) button.disabled = !ok;
    };

    picker.addEventListener('change', event => {
        const kind = (event.target as HTMLElement).closest('fieldset[data-kind]');
        update(kinds.indexOf(kind as HTMLFieldSetElement));
    });
    update(-1);
}

import {
    INVOICE_SIZES,
    PRINT_LANGUAGES,
    type PrintSettings,
    STICKER_SIZES,
} from '@ecommbd/shared/print-settings';
import { banglaToAsciiDigits } from '@ecommbd/shared/text';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Field } from '../components/form/field';
import { ImageUpload, type UploadedImage } from '../components/form/image-upload';
import { Input, Select } from '../components/ui/input';
import { SaveBar } from '../components/ui/save-bar';
import { CollapsibleCard } from '../components/ui/disclosure';
import { Page } from '../components/ui/layout';
import { Alert, Card, CardBody, CardHeader, PageHeader, PageSkeleton } from '../components/ui/misc';
import { Switch } from '../components/ui/switch';
import { adminApi } from '../lib/api';
import { useAuth } from '../lib/auth';
import { errorMap } from '../lib/form';
import { useDraft } from '../lib/use-draft';
import { useI18n } from '../lib/i18n';
import { useToast } from '../lib/toast';

const UPDATE = `
    mutation UpdatePrintSettings($input: JSON!) {
        updateBdPrintSettings(input: $input) { settings errors { path code } }
    }
`;

/** The VAT rate as typed ("7.5", "১৫") → a number, or null while it isn't one. */
function vatValue(text: string): number | null {
    const ascii = banglaToAsciiDigits(text).trim();
    if (!/^\d{1,2}(?:\.\d{1,2})?$/.test(ascii)) return null;
    return Number(ascii);
}

/**
 * Settings → Invoices and stickers (roadmap phase 06): paper sizes, what shows, language, digits,
 * footer. Phase 27 added the VAT rate printed on invoices and a logo of the invoice's own.
 */
export function PrintSettingsPage() {
    const { messages: m } = useI18n();
    const { can } = useAuth();
    const toast = useToast();
    const queryClient = useQueryClient();
    const canEdit = can('UpdateStoreSettings');
    const query = useQuery({
        queryKey: ['printSettings'],
        queryFn: () =>
            adminApi<{ bdPrintSettings: PrintSettings; bdInvoiceLogo: UploadedImage | null }>(
                '{ bdPrintSettings bdInvoiceLogo { id preview } }',
            ),
    });
    const { draft, setDraft, load, dirty, discard } = useDraft<PrintSettings>(null);
    const [errors, setErrors] = useState<Record<string, string>>({});
    const [logo, setLogo] = useState<UploadedImage | null>(null);
    const [vatText, setVatText] = useState('');
    useEffect(() => {
        if (query.data && !draft) {
            load(query.data.bdPrintSettings);
            setLogo(query.data.bdInvoiceLogo);
            setVatText(String(query.data.bdPrintSettings.vatPercent));
        }
    }, [query.data, draft]);
    const save = useMutation({
        mutationFn: (input: PrintSettings) =>
            adminApi<{
                updateBdPrintSettings: {
                    settings: PrintSettings | null;
                    errors: Array<{ path: string; code: string }>;
                };
            }>(UPDATE, { input }).then(result => result.updateBdPrintSettings),
        onSuccess: result => {
            setErrors(errorMap(result.errors));
            if (result.settings) {
                load(result.settings);
                setVatText(String(result.settings.vatPercent));
                toast.success(m.printSettings.saved);
                void queryClient.invalidateQueries({ queryKey: ['printSettings'] });
            } else {
                toast.error(m.settings.fixErrors);
            }
        },
        onError: () => toast.error(m.errors.generic),
    });
    if (!draft) return <PageSkeleton />;
    const s = m.printSettings;
    const c = m.storeControls.print;
    const invoice = (patch: Partial<PrintSettings['invoice']>) =>
        setDraft({ ...draft, invoice: { ...draft.invoice, ...patch } });
    const sticker = (patch: Partial<PrintSettings['sticker']>) =>
        setDraft({ ...draft, sticker: { ...draft.sticker, ...patch } });
    return (
        <Page width="narrow">
            <PageHeader title={s.title} description={s.description} />
            {!canEdit && (
                <div className="mb-4">
                    <Alert>{m.settings.readOnly}</Alert>
                </div>
            )}
            <form
                className="space-y-4"
                onSubmit={event => {
                    event.preventDefault();
                    save.mutate(draft);
                }}
            >
                <Card>
                    <CardHeader title={s.invoice} />
                    <CardBody>
                        <Field label={s.invoiceSize}>
                            {control => (
                                <Select
                                    {...control}
                                    value={draft.invoice.size}
                                    disabled={!canEdit}
                                    onChange={event =>
                                        invoice({
                                            size: event.target.value as PrintSettings['invoice']['size'],
                                        })
                                    }
                                    className="w-48"
                                >
                                    {INVOICE_SIZES.map(size => (
                                        <option key={size} value={size}>
                                            {m.print.sizes[size]}
                                        </option>
                                    ))}
                                </Select>
                            )}
                        </Field>
                        <Switch
                            label={s.showLogo}
                            checked={draft.invoice.showLogo}
                            disabled={!canEdit}
                            onChange={value => invoice({ showLogo: value })}
                        />
                        {draft.invoice.showLogo && (
                            <Field
                                label={c.invoiceLogo}
                                hint={c.invoiceLogoHint}
                                error={errors['invoice.logoAssetId']}
                                optional
                            >
                                {control => (
                                    <ImageUpload
                                        {...control}
                                        value={logo}
                                        maxMegabytes={2}
                                        disabled={!canEdit}
                                        onChange={image => {
                                            setLogo(image);
                                            invoice({ logoAssetId: image?.id ?? null });
                                        }}
                                    />
                                )}
                            </Field>
                        )}
                        <Switch
                            label={s.showStoreAddress}
                            checked={draft.invoice.showStoreAddress}
                            disabled={!canEdit}
                            onChange={value => invoice({ showStoreAddress: value })}
                        />
                        <Switch
                            label={s.showNote}
                            checked={draft.invoice.showNote}
                            disabled={!canEdit}
                            onChange={value => invoice({ showNote: value })}
                        />
                        <Switch
                            label={s.showReturnPolicy}
                            checked={draft.invoice.showReturnPolicy}
                            disabled={!canEdit}
                            onChange={value => invoice({ showReturnPolicy: value })}
                        />
                    </CardBody>
                </Card>
                <Card>
                    <CardHeader title={c.vat} />
                    <CardBody>
                        <Field label={c.vatPercent} hint={c.vatHint} error={errors.vatPercent}>
                            {control => (
                                <Input
                                    {...control}
                                    inputMode="decimal"
                                    className="w-32"
                                    value={vatText}
                                    maxLength={5}
                                    disabled={!canEdit}
                                    aria-invalid={vatValue(vatText) === null ? true : undefined}
                                    onChange={event => {
                                        setVatText(event.target.value);
                                        const value = vatValue(event.target.value);
                                        if (value !== null) setDraft({ ...draft, vatPercent: value });
                                    }}
                                    onBlur={() => setVatText(String(draft.vatPercent))}
                                />
                            )}
                        </Field>
                    </CardBody>
                </Card>
                <Card>
                    <CardHeader title={s.sticker} />
                    <CardBody>
                        <Field label={s.stickerSize} hint={s.stickerSizeHint}>
                            {control => (
                                <Select
                                    {...control}
                                    value={draft.sticker.size}
                                    disabled={!canEdit}
                                    onChange={event =>
                                        sticker({
                                            size: event.target.value as PrintSettings['sticker']['size'],
                                        })
                                    }
                                    className="w-56"
                                >
                                    {STICKER_SIZES.map(size => (
                                        <option key={size} value={size}>
                                            {m.print.sizes[size]}
                                        </option>
                                    ))}
                                </Select>
                            )}
                        </Field>
                        <Switch
                            label={s.showItems}
                            checked={draft.sticker.showItems}
                            disabled={!canEdit}
                            onChange={value => sticker({ showItems: value })}
                        />
                        <Switch
                            label={s.showSender}
                            checked={draft.sticker.showSender}
                            disabled={!canEdit}
                            onChange={value => sticker({ showSender: value })}
                        />
                        <Switch
                            label={s.showStickerNote}
                            checked={draft.sticker.showNote}
                            disabled={!canEdit}
                            onChange={value => sticker({ showNote: value })}
                        />
                    </CardBody>
                </Card>
                <CollapsibleCard title={s.language} forceOpen={Object.keys(errors).length > 0}>
                    <Field label={s.language}>
                        {control => (
                            <Select
                                {...control}
                                value={draft.language}
                                disabled={!canEdit}
                                onChange={event =>
                                    setDraft({
                                        ...draft,
                                        language: event.target.value as PrintSettings['language'],
                                    })
                                }
                                className="w-48"
                            >
                                {PRINT_LANGUAGES.map(language => (
                                    <option key={language} value={language}>
                                        {s.languages[language]}
                                    </option>
                                ))}
                            </Select>
                        )}
                    </Field>
                    <Switch
                        label={s.banglaDigits}
                        description={s.banglaDigitsHint}
                        checked={draft.banglaDigits}
                        disabled={!canEdit}
                        onChange={value => setDraft({ ...draft, banglaDigits: value })}
                    />
                    <p className="text-sm text-ink-muted">{s.footerHint}</p>
                    <div className="grid gap-4 sm:grid-cols-2">
                        {(['bn', 'en'] as const).map(language => (
                            <Field
                                key={language}
                                label={language === 'bn' ? s.footerBn : s.footerEn}
                                error={errors[`footerText.${language}`]}
                                optional
                            >
                                {control => (
                                    <Input
                                        {...control}
                                        value={draft.footerText[language]}
                                        maxLength={300}
                                        disabled={!canEdit}
                                        onChange={event =>
                                            setDraft({
                                                ...draft,
                                                footerText: {
                                                    ...draft.footerText,
                                                    [language]: event.target.value,
                                                },
                                            })
                                        }
                                    />
                                )}
                            </Field>
                        ))}
                    </div>
                </CollapsibleCard>
                {canEdit && (
                    <SaveBar
                        dirty={dirty}
                        saving={save.isPending}
                        saveLabel={m.settings.save}
                        onDiscard={() => {
                            discard();
                            setLogo(query.data?.bdInvoiceLogo ?? null);
                            setVatText(String(query.data?.bdPrintSettings.vatPercent ?? 0));
                        }}
                    />
                )}
            </form>
        </Page>
    );
}

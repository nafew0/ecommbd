import { CONTENT_LIMITS } from '@ecommbd/shared/content';
import { Palette } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { Field } from '../components/form/field';
import { RichTextEditor } from '../components/form/rich-text-editor';
import { Input, Textarea } from '../components/ui/input';
import { MoreFields } from '../components/ui/disclosure';
import { SaveBar } from '../components/ui/save-bar';
import { Page } from '../components/ui/layout';
import { Card, CardBody, CardHeader, PageHeader, PageSkeleton } from '../components/ui/misc';
import { Switch } from '../components/ui/switch';
import { adminApi } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useConfirm } from '../lib/confirm';
import { errorMap } from '../lib/form';
import { useDraft } from '../lib/use-draft';
import { useI18n } from '../lib/i18n';
import { useToast } from '../lib/toast';
import { type ContentPage, PAGE_FIELDS } from './content-pages';

type Lang = 'bn' | 'en';
interface Text {
    title: string;
    slug: string;
    body: string;
    seoTitle: string;
    seoDescription: string;
}
interface Draft {
    enabled: boolean;
    translations: Record<Lang, Text>;
}

const emptyText = (): Text => ({ title: '', slug: '', body: '', seoTitle: '', seoDescription: '' });

function toDraft(page: ContentPage | null): Draft {
    const text = (language: Lang): Text => {
        const found = page?.translations.find(t => t.languageCode === language);
        return found ? { ...found, slug: found.slug.normalize('NFC') } : emptyText();
    };
    return { enabled: page?.enabled ?? true, translations: { bn: text('bn'), en: text('en') } };
}

const SAVE = `
    mutation SavePage($id: ID, $input: JSON!) {
        saveBdPage(id: $id, input: $input) { page { ${PAGE_FIELDS} } errors { path code } }
    }
`;

/** Online store → Pages → a page (roadmap phase 12): title, address, text and Google fields per language. */
export function ContentPageEditPage() {
    const { id } = useParams();
    const isNew = id === 'new';
    const { messages: m } = useI18n();
    const c = m.content;
    const toast = useToast();
    const confirm = useConfirm();
    const navigate = useNavigate();
    const queryClient = useQueryClient();
    const { can } = useAuth();
    const query = useQuery({
        queryKey: ['contentPage', id],
        enabled: !isNew,
        queryFn: () =>
            adminApi<{ bdPage: ContentPage | null }>(
                `query ($id: ID!) { bdPage(id: $id) { ${PAGE_FIELDS} } }`,
                {
                    id,
                },
            ).then(result => result.bdPage),
    });
    const { draft, setDraft, load, dirty, discard } = useDraft<Draft>(isNew ? toDraft(null) : null);
    const [errors, setErrors] = useState<Record<string, string>>({});
    useEffect(() => {
        if (!isNew && query.data !== undefined && !draft) load(toDraft(query.data));
    }, [isNew, query.data, draft]);

    const save = useMutation({
        mutationFn: (input: Draft) =>
            adminApi<{
                saveBdPage: { page: ContentPage | null; errors: Array<{ path: string; code: string }> };
            }>(SAVE, {
                id: isNew ? null : id,
                input,
            }).then(result => result.saveBdPage),
        onSuccess: result => {
            setErrors(errorMap(result.errors));
            if (!result.page) {
                toast.error(m.settings.fixErrors);
                return;
            }
            toast.success(c.saved);
            void queryClient.invalidateQueries({ queryKey: ['contentPages'] });
            load(toDraft(result.page));
            if (isNew) void navigate(`/store/pages/${result.page.id}`, { replace: true });
        },
        onError: () => toast.error(m.errors.generic),
    });
    const remove = useMutation({
        mutationFn: () => adminApi(`mutation ($id: ID!) { deleteBdPage(id: $id) }`, { id }),
        onSuccess: () => {
            toast.success(c.deleted);
            void queryClient.invalidateQueries({ queryKey: ['contentPages'] });
            void navigate('/store/pages');
        },
        onError: () => toast.error(m.errors.generic),
    });

    if (!draft) return <PageSkeleton />;
    const set = (language: Lang, patch: Partial<Text>) =>
        setDraft({
            ...draft,
            translations: {
                ...draft.translations,
                [language]: { ...draft.translations[language], ...patch },
            },
        });
    const error = (language: Lang, field: keyof Text) => errors[`translations.${language}.${field}`];

    return (
        <Page width="wide">
            <PageHeader
                back={{ to: '/store/pages', label: c.back }}
                title={isNew ? c.newPage : c.editPage}
                description={c.languageHint}
                actions={
                    !isNew && can('EditStorefront') ? (
                        <Link
                            to={`/store/design/page/${id}`}
                            className="inline-flex min-h-11 items-center gap-2 rounded-md bg-primary px-4 text-sm font-medium text-white transition-colors hover:bg-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:min-h-10"
                        >
                            <Palette className="size-4" aria-hidden />
                            {c.designPage}
                        </Link>
                    ) : undefined
                }
                menu={
                    isNew
                        ? undefined
                        : [
                              {
                                  label: c.delete,
                                  tone: 'danger',
                                  onSelect: async () => {
                                      if (
                                          await confirm({
                                              title: c.deleteConfirm,
                                              confirmLabel: c.delete,
                                              danger: true,
                                          })
                                      ) {
                                          remove.mutate();
                                      }
                                  },
                              },
                          ]
                }
            />
            <form
                className="space-y-4"
                onSubmit={event => {
                    event.preventDefault();
                    save.mutate(draft);
                }}
            >
                <Card>
                    <CardBody>
                        <Switch
                            label={c.enabled}
                            checked={draft.enabled}
                            onChange={value => setDraft({ ...draft, enabled: value })}
                        />
                    </CardBody>
                </Card>
                {(['bn', 'en'] as const).map(language => {
                    const text = draft.translations[language];
                    return (
                        <Card key={language}>
                            <CardHeader title={language === 'bn' ? c.bangla : c.english} />
                            <CardBody className="space-y-4">
                                <Field label={c.title} error={error(language, 'title')}>
                                    {control => (
                                        <Input
                                            {...control}
                                            lang={language}
                                            value={text.title}
                                            maxLength={CONTENT_LIMITS.title}
                                            onChange={event => set(language, { title: event.target.value })}
                                        />
                                    )}
                                </Field>
                                <Field
                                    label={c.slug}
                                    hint={c.slugHint}
                                    error={error(language, 'slug')}
                                    optional
                                >
                                    {control => (
                                        <Input
                                            {...control}
                                            lang={language}
                                            value={text.slug}
                                            maxLength={CONTENT_LIMITS.slug}
                                            onChange={event => set(language, { slug: event.target.value })}
                                        />
                                    )}
                                </Field>
                                <Field
                                    label={c.body}
                                    hint={isNew ? c.designAfterSave : c.bodyHint}
                                    error={error(language, 'body')}
                                    optional
                                >
                                    {control => (
                                        <RichTextEditor
                                            {...control}
                                            label={c.body}
                                            lang={language}
                                            value={text.body}
                                            onChange={body => set(language, { body })}
                                        />
                                    )}
                                </Field>
                                <MoreFields
                                    label={c.seo}
                                    forceOpen={
                                        !!(
                                            draft.translations[language].seoTitle ||
                                            draft.translations[language].seoDescription ||
                                            error(language, 'seoTitle') ||
                                            error(language, 'seoDescription')
                                        )
                                    }
                                >
                                    <div className="space-y-4">
                                        <Field
                                            label={c.seoTitle}
                                            hint={c.seoTitleHint}
                                            error={error(language, 'seoTitle')}
                                            optional
                                        >
                                            {control => (
                                                <Input
                                                    {...control}
                                                    lang={language}
                                                    value={text.seoTitle}
                                                    maxLength={CONTENT_LIMITS.seoTitle}
                                                    onChange={event =>
                                                        set(language, { seoTitle: event.target.value })
                                                    }
                                                />
                                            )}
                                        </Field>
                                        <Field
                                            label={c.seoDescription}
                                            hint={c.seoDescriptionHint}
                                            error={error(language, 'seoDescription')}
                                            optional
                                        >
                                            {control => (
                                                <Textarea
                                                    {...control}
                                                    lang={language}
                                                    rows={3}
                                                    value={text.seoDescription}
                                                    maxLength={CONTENT_LIMITS.seoDescription}
                                                    onChange={event =>
                                                        set(language, { seoDescription: event.target.value })
                                                    }
                                                />
                                            )}
                                        </Field>
                                    </div>
                                </MoreFields>
                            </CardBody>
                        </Card>
                    );
                })}
                <SaveBar
                    dirty={dirty}
                    saving={save.isPending}
                    saveLabel={m.settings.save}
                    onDiscard={discard}
                />
            </form>
        </Page>
    );
}

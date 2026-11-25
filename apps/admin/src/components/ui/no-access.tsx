import { Lock } from 'lucide-react';
import { Link } from 'react-router';
import { useI18n } from '../../lib/i18n';
import { Card, EmptyState } from './misc';

/** What a screen shows when the person's role can't open it: a plain sentence, never an error dump. */
export function NoAccess() {
    const { messages: m } = useI18n();
    const s = m.staff.noAccess;
    return (
        <Card data-testid="no-access">
            <EmptyState
                icon={<Lock className="size-6" aria-hidden />}
                title={s.title}
                body={s.body}
                action={
                    <Link to="/" className="font-medium text-accent underline">
                        {s.home}
                    </Link>
                }
            />
        </Card>
    );
}

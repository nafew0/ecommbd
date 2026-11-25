import { useQuery, useQueryClient } from '@tanstack/react-query';
import { MapPin } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Field } from '../components/form/field';
import { Button } from '../components/ui/button';
import { Select } from '../components/ui/input';
import { Page } from '../components/ui/layout';
import { Alert, Card, CardBody, EmptyState, PageHeader, PageSkeleton } from '../components/ui/misc';
import { adminApi } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useI18n } from '../lib/i18n';
import { useToast } from '../lib/toast';

interface Unmapped {
    courier: string;
    districtId: string;
    thanaId: string;
    districtName: string;
    thanaName: string;
    orderIds: string[];
}

interface Place {
    id: number;
    name: string;
}

const UNMAPPED = `{ bdUnmappedAddresses { courier districtId thanaId districtName thanaName orderIds } }`;
const CITIES = `{ pathao: bdCourierCities(courier: "pathao") { id name } redx: bdCourierCities(courier: "redx") { id name } }`;
const ZONES = `query ($courier: String!, $cityId: Int!) { bdCourierZones(courier: $courier, cityId: $cityId) { id name } }`;
const MAP = `mutation ($courier: String!, $districtId: String!, $thanaId: String!, $cityId: Int!, $zoneId: Int!) {
    setBdCourierMapping(courier: $courier, districtId: $districtId, thanaId: $thanaId, cityId: $cityId, zoneId: $zoneId)
}`;
const BOOK_MANY = `mutation ($orderIds: [ID!]!, $courier: String!) { bookBdCouriers(orderIds: $orderIds, courier: $courier) }`;

/**
 * Unmapped addresses (roadmap phases 19 and 25): thanas Pathao or RedX couldn't match by name.
 * Staff choose the courier's own place once (Pathao's city and zone; for RedX the district, already
 * chosen, and RedX's area); it's saved for every later order, and the waiting orders are booked.
 */
export function UnmappedAddressesPage() {
    const { messages: m } = useI18n();
    const u = m.couriers.unmapped;
    const query = useQuery({
        queryKey: ['unmappedAddresses'],
        queryFn: () =>
            adminApi<{ bdUnmappedAddresses: Unmapped[] }>(UNMAPPED).then(r => r.bdUnmappedAddresses),
    });
    const cities = useQuery({
        queryKey: ['courierCities'],
        queryFn: () => adminApi<Record<string, Place[]>>(CITIES),
    });
    if (query.isPending || cities.isPending) return <PageSkeleton />;
    const items = query.data ?? [];
    return (
        <Page width="full">
            <PageHeader title={u.title} description={m.couriers2.unmapped.description} />
            {[...new Set(items.map(item => item.courier))]
                .filter(courier => (cities.data?.[courier] ?? []).length === 0)
                .map(courier => (
                    <div className="mb-4" key={courier}>
                        <Alert tone="warning">
                            <Link to="/settings/couriers" className="underline">
                                {m.couriers2.unmapped.noPlaces(m.couriers.names[courier] ?? courier)}
                            </Link>
                        </Alert>
                    </div>
                ))}
            {items.length === 0 ? (
                <EmptyState icon={<MapPin className="size-6" aria-hidden />} title={u.empty} body="" />
            ) : (
                <ul className="space-y-3">
                    {items.map(item => (
                        <li key={`${item.courier}-${item.districtId}-${item.thanaId}`}>
                            <MapCard item={item} cities={cities.data?.[item.courier] ?? []} />
                        </li>
                    ))}
                </ul>
            )}
        </Page>
    );
}

function MapCard({ item, cities }: { item: Unmapped; cities: Place[] }) {
    const { messages: m } = useI18n();
    const u = m.couriers.unmapped;
    const toast = useToast();
    const { can } = useAuth();
    const queryClient = useQueryClient();
    const u2 = m.couriers2.unmapped;
    // RedX lists its areas by district, numbered from our district ID (BD3026 → 3026): already known.
    const [cityId, setCityId] = useState<number | null>(
        item.courier === 'redx' ? Number(item.districtId.replace(/^BD/, '')) || null : null,
    );
    const [zoneId, setZoneId] = useState<number | null>(null);
    const [busy, setBusy] = useState(false);
    const zones = useQuery({
        queryKey: ['courierZones', item.courier, cityId],
        queryFn: () =>
            adminApi<{ bdCourierZones: Place[] }>(ZONES, { courier: item.courier, cityId }).then(
                r => r.bdCourierZones,
            ),
        enabled: !!cityId,
    });
    const save = async () => {
        if (!cityId || !zoneId) return;
        setBusy(true);
        try {
            await adminApi(MAP, {
                courier: item.courier,
                districtId: item.districtId,
                thanaId: item.thanaId,
                cityId,
                zoneId,
            });
            await adminApi(BOOK_MANY, { orderIds: item.orderIds, courier: item.courier });
            toast.success(u.saved);
            void queryClient.invalidateQueries({ queryKey: ['unmappedAddresses'] });
        } catch {
            toast.error(m.errors.generic);
        } finally {
            setBusy(false);
        }
    };
    return (
        <Card>
            <CardBody className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-semibold">
                        {item.thanaName}, {item.districtName}{' '}
                        <span className="font-normal text-ink-muted">
                            · {m.couriers.names[item.courier] ?? item.courier}
                        </span>
                    </p>
                    <span className="text-sm text-ink-muted">{u.orders(item.orderIds.length)}</span>
                </div>
                {can('BookCourier') && (
                    <div className="flex flex-wrap items-end gap-3">
                        <Field label={u2.city[item.courier] ?? u.city}>
                            {control => (
                                <Select
                                    {...control}
                                    className="w-56"
                                    value={cityId ?? ''}
                                    onChange={event => {
                                        setCityId(Number(event.target.value) || null);
                                        setZoneId(null);
                                    }}
                                >
                                    <option value="">—</option>
                                    {cities.map(city => (
                                        <option key={city.id} value={city.id}>
                                            {city.name}
                                        </option>
                                    ))}
                                </Select>
                            )}
                        </Field>
                        <Field label={u2.zone[item.courier] ?? u.zone}>
                            {control => (
                                <Select
                                    {...control}
                                    className="w-56"
                                    value={zoneId ?? ''}
                                    disabled={!cityId}
                                    onChange={event => setZoneId(Number(event.target.value) || null)}
                                >
                                    <option value="">—</option>
                                    {(zones.data ?? []).map(zone => (
                                        <option key={zone.id} value={zone.id}>
                                            {zone.name}
                                        </option>
                                    ))}
                                </Select>
                            )}
                        </Field>
                        <Button loading={busy} disabled={!cityId || !zoneId} onClick={() => void save()}>
                            {u.save}
                        </Button>
                    </div>
                )}
            </CardBody>
        </Card>
    );
}

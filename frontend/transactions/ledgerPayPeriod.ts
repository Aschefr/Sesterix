export type PeriodDirection = 'prev' | 'next' | 'current';
type PeriodKind = 'active' | 'skipped' | 'history';
export interface Payment { date: string; amount: number; validated_pay_date?: string; logical_period?: string }
interface PeriodSource {
    history: boolean;
    skipped: boolean;
    bounds: { start: string; end: string; pay?: Payment | null } | null;
    historicalPay?: Payment;
    nextDate: string;
    nextAmount: number;
    validatedDate?: string;
    logicalPeriod?: string;
    previous: boolean;
    next: boolean;
}
export interface PayPeriodData {
    kind: PeriodKind;
    date: string;
    amount: number;
    start: string;
    end: string;
    oldest?: string;
    previous: boolean;
    next: boolean;
}

/** Dernier jour des sorties prévues avant la paie : son jour, ou aujourd'hui quand elle est en retard. */
export function lastDayBeforePay(nextPay: string, today = new Date()) {
    const pad = (n: number) => String(n).padStart(2, '0');
    const todayISO = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
    const pay = nextPay.slice(0, 10);
    return pay < todayISO ? todayISO : pay;
}

export function fallbackStart(validated?: string, logicalPeriod?: string) {
    if (validated) {
        const date = new Date(validated);
        date.setDate(date.getDate() + 1);
        return date.toISOString().slice(0, 10);
    }
    if (!logicalPeriod) return '';
    const [year, month] = logicalPeriod.split('-').map(Number);
    return new Date(year, month - 1, 1).toISOString().slice(0, 10);
}

export function payPeriodData(source: PeriodSource): PayPeriodData {
    const { bounds, historicalPay, history } = source;
    const date = history ? bounds?.start ?? historicalPay?.date ?? '' : source.nextDate;
    const amount = history ? (bounds ? bounds.pay?.amount : historicalPay?.amount) ?? 0 : source.nextAmount;
    return {
        date, amount, previous: source.previous, next: source.next,
        kind: history ? 'history' : source.skipped ? 'skipped' : 'active',
        start: bounds?.start ?? fallbackStart(history ? historicalPay?.validated_pay_date : source.validatedDate,
            history ? historicalPay?.logical_period : source.logicalPeriod),
        end: bounds?.end ?? date,
    };
}

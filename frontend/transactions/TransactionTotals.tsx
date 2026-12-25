import type {Totals} from './ledgerTotals';
export {transactionTotals,type Totals} from './ledgerTotals';

export function TransactionTotals({ totals, t, money }: { totals: Totals; t(key: string): string; money(value: number): string }) {
    const netColor = totals.net > 0 ? 'var(--color-income)' : totals.net < 0 ? 'var(--color-expense)' : 'inherit';
    const fields = [
        { key: 'allops_label_operations', value: totals.count, color: 'inherit' },
        { key: 'allops_label_expenses', value: money(totals.expense), color: 'var(--color-expense)' },
        { key: 'type_income', value: money(totals.income), color: 'var(--color-income)' },
        { key: 'allops_label_total_shown', value: money(totals.net), color: netColor },
    ];
    return <div className="history-totals-grid" style={{ display: 'flex', gap: 16, flexWrap: 'wrap', width: '100%', alignItems: 'center' }}>
        {fields.map(({ key,value,color }, index) => <div key={key} className={index === 3 ? 'total-affiche-box' : undefined}
            style={{ flex: 1, minWidth: index ? 100 : 70, textAlign: index === 3 ? 'right' : undefined }}>
            <span style={{ color: 'var(--text-muted)', fontSize: 11, whiteSpace: 'nowrap' }}>{t(key)}</span> <br /> <strong className={index ? 'history-totals-amount' : undefined} style={{ fontSize: index === 3 ? 15 : 14, color, whiteSpace: 'nowrap' }}>{value}</strong>
        </div>)}
    </div>;
}

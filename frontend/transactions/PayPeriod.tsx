import {PrivateText} from '../common/privateText';
import {LineIcon} from '../layout/LineIcon';
import type {PayPeriodData,PeriodDirection} from './ledgerPayPeriod';
export {fallbackStart,payPeriodData,type PayPeriodData,type Payment,type PeriodDirection} from './ledgerPayPeriod';

interface Props {
    data: PayPeriodData;
    t(key: string): string;
    money(amount: number): string;
    formatDate(value: string): string;
    navigate(direction: PeriodDirection): void;
    skip(): void;
}
export function PayPeriod({ data, t, money, formatDate, navigate, skip }: Props) {
    const { kind } = data;
    const format = (s: string) => s ? formatDate(s) : '';
    const description = t('paycheck_widget_' + kind + '_desc').replaceAll('{date}', format(data.date))
        .replaceAll('{amount}', money(data.amount)).replaceAll('{period_start}', format(data.start)).replaceAll('{period_end}', format(data.end));
    const action = <button className={'btn ' + (kind === 'skipped' ? 'btn-secondary' : 'btn-primary')}
            disabled={kind === 'history'} title={kind === 'history' ? t('tooltip_historical_disabled') : undefined} onClick={skip}>
            <LineIcon name={kind === 'skipped' ? 'arrow-counter-clockwise' : 'skip-forward'}/> {t('paycheck_widget_btn_' + (kind === 'skipped' ? 'cancel' : 'force'))}</button>;
    return <div className={'paycheck-widget-inner pay-period-' + kind}><div className="paycheck-widget-top">
        <div className="paycheck-widget-info"><div className="paycheck-widget-icon"><LineIcon name="calendar-blank"/></div><div className="paycheck-widget-text">
            <span className="paycheck-widget-title">{t('paycheck_widget_status_' + kind)}</span>
            <span id="paycheckWidgetDesc" className="paycheck-widget-desc"><PrivateText text={description}/>{data.oldest && kind !== 'history' &&
                t('paycheck_widget_unreconciled_suffix').replaceAll('{date}', format(data.oldest))}</span></div></div>
        <div className="paycheck-widget-nav"><div className="paycheck-nav-arrows">
            <button className="btn btn-sm" title={t('tooltip_prev_period')} disabled={!data.previous} onClick={() => navigate('prev')}><LineIcon name="caret-left"/></button>
            <button className="btn btn-sm" title={t('btn_current_period')} onClick={() => navigate('current')}><LineIcon name="calendar-blank"/></button>
            <button className="btn btn-sm" title={t('tooltip_next_period')} disabled={!data.next} onClick={() => navigate('next')}><LineIcon name="caret-right"/></button>
        </div></div></div>
        <div className="paycheck-widget-actions">{kind === 'skipped' ? action : <div style={{display:'flex',gap:8,alignItems:'center'}}>{action}</div>}</div>
    </div>;
}

import {PrivateText} from '../common/privateText';
import {EmojiIcon, IconText} from '../layout/IconText';
import { decimals } from './amounts';

export interface BreakEvenData {
    is_overdraft_risk: boolean;
    break_even_monthly_saving: number;
    avg_variable_expense: number;
    is_fixed_expenses_deficit: boolean;
    fixed_deficit_monthly: number;
    break_even_var_reduction_pct: number;
    horizon_months: number;
    simulated_final_balance: number;
}
export interface BreakEvenProps {
    data: BreakEvenData | null; adjustment: number; t(key: string): string;
    apply(percent: number): void; reset(): void;
}
export function BreakEvenAdvice({ data, adjustment, t, apply, reset }: BreakEvenProps) {
    if (!data) return null;
    let icon, message, button, action, tone;
    if (data.is_overdraft_risk && data.break_even_monthly_saving > 0 && data.avg_variable_expense > 0) {
        if (data.is_fixed_expenses_deficit) {
            tone = 'fixed'; icon = '⚠️';
            message = t('sim_break_even_fixed_warning').replace('{amount}', decimals.format(data.fixed_deficit_monthly || data.break_even_monthly_saving));
            button = '⚡ ' + t('sim_btn_apply_max_effort');
            action = () => apply(100);
        } else {
            tone = 'advice'; icon = '💡';
            const amount = decimals.format(data.break_even_monthly_saving);
            const target = Math.min(100, Math.ceil(data.break_even_var_reduction_pct));
            const current = Math.round(adjustment * 100);
            message = t(current ? 'sim_break_even_advice_current' : 'sim_break_even_advice')
                .replace('{months}', String(data.horizon_months)).replace('{amount}', amount).replace('{pct}', String(target))
                .replace('{current}', (current > 0 ? '+' : '') + current);
            button = '✨ ' + t('sim_btn_apply_break_even').replace('{pct}', String(target)).replace('{amount}', amount);
            action = () => apply(target);
        }
    } else if (!data.is_overdraft_risk && adjustment < 0) {
        tone = 'success'; icon = '✅';
        message = t('sim_break_even_success').replace('{pct}', String(Math.round(Math.abs(adjustment) * 100)))
            .replace('{euros}', Math.abs(Math.round((data.avg_variable_expense || 0) * adjustment)).toLocaleString('fr-FR'))
            .replace('{bal}', decimals.format(data.simulated_final_balance));
        button = '↺ ' + t('sim_btn_reset_effort');
        action = reset;
    } else return null;
    return <div className={'sim-break-even-container sim-break-' + tone}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ fontSize: 18 }}><EmojiIcon emoji={icon}/></span>
            <div>{tone !== 'success' && <div className="sim-break-title">{t('sim_break_even_title')}</div>}
                <div className="sim-break-message">{message.split(/<strong>(.*?)<\/strong>/g).map((part, i) =>
                    i % 2 ? <strong key={i}><PrivateText text={part}/></strong> : <PrivateText key={i} text={part}/>)}</div></div>
        </div>
        <button className={'btn btn-xs sim-break-even-btn ' + (tone === 'success' ? 'btn-ghost text-muted' : tone === 'fixed' ? 'btn-secondary' : 'btn-primary')}
            onClick={action}><IconText text={button.slice(0, button.indexOf(' ') + 1)}/><PrivateText text={button.slice(button.indexOf(' ') + 1)}/></button>
    </div>;
}

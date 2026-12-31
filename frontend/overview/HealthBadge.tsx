import type {CockpitStats} from './cockpitFinances';
import {LineIcon} from '../layout/LineIcon';

export interface HealthSnapshot {stats:CockpitStats; provisionalTip:string; organization:boolean; forecastDeficit?:boolean; otherAccount?:boolean}

export function HealthBadge({model,t,money}:{model?:HealthSnapshot; t(key:string):string; money(value:number):string}) {
    if (!model) return <div id="ovHealthBadge" className="overview-health-badge">—</div>;
    const {stats,provisionalTip,organization}=model;
    const warning=stats.overdraft_warning;
    let tone='success', title='', icon='check-circle', aboutMain=false;
    let label=organization ? t('overview_org_health_ok') || '✨ Trésorerie Saine' : t('overview_health_ok') || '✨ Budget Équilibré';
    if (warning?.covered_by_income) {
        tone='warning'; icon='hourglass'; aboutMain=true;
        label=t('overview_health_contingent_cashflow') || '⏳ Vigilance trésorerie';
        const values={date:window.formatDate(warning.date),amount:money(warning.projected_balance),
            income:money(warning.planned_income_before_risk || warning.planned_income_total || 0)};
        const template=t('overview_health_contingent_tooltip') || 'Creux de trésorerie temporaire ({amount} au {date}) absorbé par les rentrées prévues (+{income}).';
        title=template.replace('{date}',values.date).replace('{amount}',values.amount).replace('{income}',values.income);
    } else if (warning) {
        tone='danger'; icon='warning'; aboutMain=true;
        label=t('overview_health_danger') || '⚠️ Risque Découvert';
    } else if (stats.rest_to_live < 0) {
        tone='warning'; icon='warning-circle'; aboutMain=true;
        label=t('overview_health_warning') || '⚡ Reste à vivre négatif';
    } else if (model.forecastDeficit) {
        // Pas d'alerte de découvert, mais la prévision de fin de période (dépenses courantes estimées comprises) est négative
        tone='warning'; icon='warning-circle';
        label=t('overview_health_forecast_deficit') || 'Solde prévu négatif';
    } else if (provisionalTip) {
        tone='warning'; icon='hourglass';
        label=t('overview_health_provisional');
        title=provisionalTip;
    }
    // L'emoji en tête des libellés traduits laisse la place à une icône au trait
    // Alerte de découvert et reste à vivre sont ceux du compte principal : dit quand un autre compte est affiché
    const text=label.replace(/^\p{Extended_Pictographic}\uFE0F?\s*/u,'')
        +(aboutMain && model.otherAccount ? ' '+(t('overview_health_main_account') || '(compte principal)') : '');
    return <div id="ovHealthBadge" className={'overview-health-badge '+tone+' badge-'+tone} title={title}><LineIcon name={icon} size={14}/>{text}</div>;
}

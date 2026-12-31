import type {Meta,StoryObj} from '@storybook/react-vite';
import {expect} from 'storybook/test';
import en from '../../static/i18n/en.json';
import fr from '../../static/i18n/fr.json';
import {HealthBadge} from './HealthBadge';

export default {title:'Cockpit/Health badge',component:HealthBadge} satisfies Meta<typeof HealthBadge>;

export const CoveredCashflow:StoryObj<typeof HealthBadge> = {
    beforeEach:()=>{
        const previous=window.formatDate;
        window.formatDate=date=>String(date);
        return ()=>{window.formatDate=previous;};
    },
    render:()=> <>{[fr,en].map((dictionary,index)=><HealthBadge key={index}
        model={{organization:false,provisionalTip:'',stats:{rest_to_live:1032.45,overdraft_warning:{
            covered_by_income:true,planned_income_before_risk:200.05,projected_balance:-12.55,date:'2026-12-03'}}}}
        t={key=>(dictionary as Record<string,string>)[key]} money={amount=>amount.toFixed(2)}/>)}</>,
    play:async({canvasElement})=>{
        const labels=canvasElement.querySelectorAll<HTMLElement>('.overview-health-badge');
        await expect(labels).toHaveLength(2);
        for(const badge of labels) {
            await expect(badge).toHaveClass('warning');
            for(const value of ['-12.55','200.05','2026-12-03']) await expect(badge.title).toContain(value);
        }
        await expect(labels[0].title).not.toBe(labels[1].title);
    }
};

export const LineIconInsteadOfEmoji:StoryObj<typeof HealthBadge> = {
    render:()=> <HealthBadge model={{organization:false,provisionalTip:'',stats:{rest_to_live:12}}}
        t={key=>(fr as Record<string,string>)[key]} money={amount=>amount.toFixed(2)}/>,
    play:async({canvasElement})=>{
        const badge=canvasElement.querySelector<HTMLElement>('.overview-health-badge')!;
        await expect(badge.querySelector('svg.line-ico')).not.toBeNull();
        await expect(badge.textContent).toBe(fr.overview_health_ok.replace(/^\p{Extended_Pictographic}️?\s*/u,''));
        await expect(/\p{Extended_Pictographic}/u.test(badge.textContent ?? '')).toBe(false);
    }
};

// Le reste à vivre est celui du compte principal : le badge le dit quand un autre compte est affiché, et ne le dit
// pas pour l'alerte du compte affiché lui-même (solde prévu négatif)
export const SaysWhenItSpeaksOfTheMainAccount:StoryObj<typeof HealthBadge> = {
    render:()=> <>{[{rest_to_live:-40},{rest_to_live:12},{rest_to_live:12,overdraft_warning:{date:'2027-01-10',projected_balance:-50}}].map((stats,index)=><HealthBadge key={index}
        model={{organization:false,provisionalTip:'',stats,otherAccount:true,forecastDeficit:true}}
        t={key=>(fr as Record<string,string>)[key]} money={amount=>amount.toFixed(2)}/>)}</>,
    play:async({canvasElement})=>{
        const [main,shown,overdraft]=[...canvasElement.querySelectorAll<HTMLElement>('.overview-health-badge')].map(badge=>badge.textContent);
        await expect(overdraft).toBe(fr.overview_health_danger+' '+fr.overview_health_main_account);
        await expect(main).toBe(fr.overview_health_warning+' '+fr.overview_health_main_account);
        await expect(shown).toBe(fr.overview_health_forecast_deficit);
    }
};

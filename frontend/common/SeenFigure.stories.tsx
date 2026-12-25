import type {Meta,StoryObj} from '@storybook/react-vite';
import {useRef,useState} from 'react';
import {expect,waitFor} from 'storybook/test';
import {SeenBadge,changeMoment,useSeenFigure,whenText} from './seenFigure';

const money=(amount:number)=>amount.toFixed(2)+' €';
function Figure({id,start}:{id:string;start:number}) {
    const [value,setValue]=useState(start);
    const ref=useRef<HTMLDivElement>(null);
    const seen=useSeenFigure(id,value,ref);
    return <div>
        <div className="label">Reste à vivre<SeenBadge figure={seen} value={value} money={money}/></div>
        <div ref={ref} className="amount">{seen.shown===null ? '' : seen.shown.toFixed(2)}</div>
        <button type="button" onClick={()=>setValue(v=>Math.round((v-30)*100)/100)}>Dépense de 30 €</button>
        <button type="button" onClick={()=>setValue(v=>Math.round((v-0.4)*100)/100)}>Dépense de 0,40 €</button>
    </div>;
}
// Mémoire du profil en mémoire vive : chaque histoire part d'un état connu
type Entry=[number,number,number?,number?,number?,number?];
function memory(seen:Record<string,Entry>) {
    const store=new Map<string,string>([['seen_figures',JSON.stringify(seen)]]);
    const previous=window.ProfileStorage;
    window.ProfileStorage={get:key=>store.get(key) ?? null,set:(key,value)=>void store.set(key,String(value)),remove:key=>void store.delete(key)};
    return {read:()=>JSON.parse(store.get('seen_figures') || '{}') as Record<string,Entry>,restore:()=>{window.ProfileStorage=previous;}};
}
let mem:ReturnType<typeof memory>;
let changed=0;

export default {title:'Commun/Dernier chiffre vu',component:Figure,parameters:{privacyExample:'.amount, button'}} satisfies Meta<typeof Figure>;

export const FirstTimeNoBadge:StoryObj<typeof Figure> = {
    args:{id:'cockpit:rav:all:2026-12-01',start:1268.15},
    beforeEach:()=>{mem=memory({}); return mem.restore;},
    play:async({canvasElement})=>{
        await waitFor(()=>expect(mem.read()['cockpit:rav:all:2026-12-01']?.[0]).toBe(1268.15));
        await expect(canvasElement.querySelector('.amount')!.textContent).toBe('1268.15');
        await expect(canvasElement.querySelector('.sx-seen-badge')).toBeNull();
    }
};

export const ChangedSinceLastSeen:StoryObj<typeof Figure> = {
    args:{id:'cockpit:rav:all:2026-12-01',start:1268.15},
    beforeEach:()=>{mem=memory({'cockpit:rav:all:2026-12-01':[1312.40,Date.now()-3600000]}); return mem.restore;},
    play:async({canvasElement,userEvent})=>{
        const amount=canvasElement.querySelector<HTMLElement>('.amount')!;
        // Un court instant sur l'ancien chiffre, puis il glisse vers le nouveau, surligné
        await expect(amount.textContent).toBe('1312.40');
        await waitFor(()=>expect(amount.classList.contains('sx-seen-moving')).toBe(true),{timeout:2000});
        await waitFor(()=>expect(amount.textContent).toBe('1268.15'),{timeout:3000});
        await waitFor(()=>expect(amount.classList.contains('sx-seen-moving')).toBe(false),{timeout:3000});
        const badge=canvasElement.querySelector<HTMLElement>('.sx-seen-badge')!;
        await expect(badge.textContent).toContain('44.25 €');
        await expect(badge.textContent).toContain('↓');
        await expect(badge.getAttribute('aria-label')).toMatch(/^Ce montant a évolué de −44\.25 € aujourd'hui à /);
        await expect(mem.read()['cockpit:rav:all:2026-12-01'].slice(0,4)).toEqual([1268.15,expect.any(Number),1312.40,1268.15]);
        // Un appui ouvre la bulle, un second la referme
        await userEvent.click(badge);
        const tip=document.querySelector<HTMLElement>('.sx-seen-tip')!;
        await expect(tip.textContent).toMatch(/^Ce montant a évolué de −44\.25 € aujourd'hui à \d/);
        await userEvent.click(badge);
        await expect(document.querySelector('.sx-seen-tip')).toBeNull();
        // Un changement dans la foulée (synchro en plusieurs temps) s'ajoute à l'écart affiché
        await userEvent.click(canvasElement.querySelector('button')!);
        await waitFor(()=>expect(amount.textContent).toBe('1238.15'),{timeout:3000});
        await expect(canvasElement.querySelector('.sx-seen-badge')!.textContent).toContain('74.25 €');
        await expect(mem.read()['cockpit:rav:all:2026-12-01'][0]).toBe(1238.15);
    }
};

export const BadgeStaysUntilNextChange:StoryObj<typeof Figure> = {
    args:{id:'cockpit:rav:all:2026-12-01',start:1268.15},
    // Changement montré il y a 2 h : la pastille est toujours là, sans nouveau glissement
    beforeEach:()=>{mem=memory({'cockpit:rav:all:2026-12-01':[1268.15,Date.now()-7200000,1312.40,1268.15,Date.now()-7200000]}); return mem.restore;},
    play:async({canvasElement,userEvent})=>{
        const amount=canvasElement.querySelector<HTMLElement>('.amount')!;
        await expect(canvasElement.querySelector('.sx-seen-badge')!.textContent).toContain('44.25 €');
        await expect(amount.textContent).toBe('1268.15');
        await new Promise(resolve=>setTimeout(resolve,700));
        await expect(amount.classList.contains('sx-seen-moving')).toBe(false);
        // Le changement suivant remplace l'écart
        await userEvent.click(canvasElement.querySelector('button')!);
        await waitFor(()=>expect(amount.textContent).toBe('1238.15'),{timeout:3000});
        await expect(canvasElement.querySelector('.sx-seen-badge')!.textContent).toContain('30.00 €');
    }
};

export const BadgeGoneAfterADay:StoryObj<typeof Figure> = {
    args:{id:'cockpit:rav:all:2026-12-01',start:1268.15},
    beforeEach:()=>{mem=memory({'cockpit:rav:all:2026-12-01':[1268.15,Date.now()-90000000,1312.40,1268.15,Date.now()-90000000]}); return mem.restore;},
    play:async({canvasElement})=>{
        await expect(canvasElement.querySelector('.amount')!.textContent).toBe('1268.15');
        await expect(canvasElement.querySelector('.sx-seen-badge')).toBeNull();
    }
};

export const WaitsUntilUncovered:StoryObj<typeof Figure> = {
    args:{id:'cockpit:rav:all:2026-12-01',start:1268.15},
    beforeEach:()=>{
        mem=memory({'cockpit:rav:all:2026-12-01':[1312.40,Date.now()-3600000]});
        // Une fenêtre par-dessus tout l'écran : le chiffre attend qu'elle se ferme
        const cover=document.createElement('div');
        cover.id='sx-test-cover';
        cover.style.cssText='position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,.3)';
        document.body.appendChild(cover);
        return ()=>{cover.remove(); mem.restore();};
    },
    play:async({canvasElement})=>{
        const amount=canvasElement.querySelector<HTMLElement>('.amount')!;
        await new Promise(resolve=>setTimeout(resolve,1500));
        await expect(amount.textContent).toBe('1312.40');
        await expect(mem.read()['cockpit:rav:all:2026-12-01'][0]).toBe(1312.40);
        document.getElementById('sx-test-cover')!.remove();
        await waitFor(()=>expect(amount.textContent).toBe('1268.15'),{timeout:3000});
        await expect(canvasElement.querySelector('.sx-seen-badge')!.textContent).toContain('44.25 €');
    }
};

export const SmallChangeIgnored:StoryObj<typeof Figure> = {
    args:{id:'budget:env:7:2026-12-01~2026-12-31',start:200},
    beforeEach:()=>{mem=memory({'budget:env:7:2026-12-01~2026-12-31':[200.6,Date.now()-60000]}); return mem.restore;},
    play:async({canvasElement,userEvent})=>{
        await waitFor(()=>expect(mem.read()['budget:env:7:2026-12-01~2026-12-31'][0]).toBe(200));
        await expect(canvasElement.querySelector('.amount')!.textContent).toBe('200.00');
        await userEvent.click(canvasElement.querySelectorAll('button')[1]);
        await expect(canvasElement.querySelector('.amount')!.textContent).toBe('199.60');
        await expect(canvasElement.querySelector('.sx-seen-badge')).toBeNull();
    }
};

export const NewPeriodStartsClean:StoryObj<typeof Figure> = {
    args:{id:'cockpit:rav:all:2026-12-28',start:1980},
    beforeEach:()=>{mem=memory({'cockpit:rav:all:2026-11-28':[35.2,Date.now()-86400000]}); return mem.restore;},
    play:async({canvasElement})=>{
        await waitFor(()=>expect(mem.read()['cockpit:rav:all:2026-12-28']?.[0]).toBe(1980));
        await expect(canvasElement.querySelector('.amount')!.textContent).toBe('1980.00');
        await expect(canvasElement.querySelector('.sx-seen-badge')).toBeNull();
    }
};

export const WhenWording:StoryObj<typeof Figure> = {
    args:{id:'x',start:1},
    beforeEach:()=>{mem=memory({}); return mem.restore;},
    play:async()=>{
        const now=new Date(2026,11,16,9,30);
        await expect(whenText(new Date(2026,11,16,7,5).getTime(),now)).toMatch(/^aujourd'hui à 07:05$/);
        await expect(whenText(new Date(2026,11,15,21,14).getTime(),now)).toMatch(/^hier à 21:14$/);
        await expect(whenText(new Date(2026,11,12,21,14).getTime(),now)).toMatch(/^le 12 déc\.? à 21:14$/);
    }
};

export const DatedWhenTheDataChanged:StoryObj<typeof Figure> = {
    args:{id:'cockpit:rav:all:2026-12-01',start:1268.15},
    // Vu il y a 3 h ; le relevé bancaire a fait bouger le montant il y a 90 min ; l'écart n'apparaît que maintenant
    beforeEach:()=>{
        mem=memory({'cockpit:rav:all:2026-12-01':[1312.40,Date.now()-3*3600000]});
        changed=Date.now()-90*60000;
        const original=window.fetch;
        window.fetch=async(input,init)=>String(input).includes('/api/autopilot/status')
            ? new Response(JSON.stringify({data_changed_at:new Date(changed).toISOString()}),{headers:{'Content-Type':'application/json'}})
            : original(input,init);
        return ()=>{window.fetch=original; mem.restore();};
    },
    play:async({canvasElement})=>{
        await waitFor(()=>expect(mem.read()['cockpit:rav:all:2026-12-01'][4]).toBe(changed),{timeout:3000});
        const badge=canvasElement.querySelector<HTMLElement>('.sx-seen-badge')!;
        await waitFor(()=>expect(badge.getAttribute('aria-label')).toBe('Ce montant a évolué de −44.25 € '+whenText(changed)));
        // La pastille vit 24 h à partir du moment où l'écart a été montré, pas du changement
        await expect(mem.read()['cockpit:rav:all:2026-12-01'][5]).toBeGreaterThan(changed);
    }
};

export const ChangeMomentRules:StoryObj<typeof Figure> = {
    args:{id:'x',start:1},
    beforeEach:()=>{mem=memory({}); return mem.restore;},
    play:async()=>{
        const seen=new Date(2026,11,17,18,5).getTime(), now=new Date(2026,11,17,22,12).getTime();
        const sync=new Date(2026,11,17,20,31).getTime();
        // Écriture du serveur après le dernier regard : c'est elle
        await expect(changeMoment(seen,now,sync)).toBe(sync);
        // Écriture antérieure au dernier regard (déjà vue) : rien de mieux que le moment où l'écart apparaît
        await expect(changeMoment(seen,now,new Date(2026,11,17,17,0).getTime())).toBe(now);
        // Horloge du serveur en avance : jamais dans le futur
        await expect(changeMoment(seen,now,now+60000)).toBe(now);
        // Rien côté serveur, mais minuit est passé depuis le dernier regard : le changement du jour
        const nextMorning=new Date(2026,11,18,7,40).getTime();
        await expect(changeMoment(seen,nextMorning,null)).toBe(new Date(2026,11,18,0,0).getTime());
    }
};

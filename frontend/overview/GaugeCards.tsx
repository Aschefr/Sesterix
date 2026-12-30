import {PrivateText} from '../common/privateText';
import { useRef, type ReactNode } from 'react';
import { renderContainer } from '../containerRoot';
import { AnalogGauge, useGaugeAnimation, type GaugeLabels } from './GaugeGraphics';
import { SeenBadge, shownPercent, useSeenFigure } from '../common/seenFigure';

import { percentSign } from '../locale/punctuation';
export interface GaugeNote { text: string; title: string }
export interface InstallmentLink extends GaugeNote { group: 'late' | 'skip' }
/** Montant suivi par « dernier chiffre vu » : son identifiant (période comprise) et sa valeur */
export interface Figure { id: string; value: number }
interface Gauge { color: string; label: string; tooltip: string; amount: string; detail: string; provisional?: GaugeNote; figure?: Figure }
interface Ring extends Gauge {
    percent: number; planned: number | null; variant: string; plannedTitle: string; privateDetail: boolean; negative?: boolean;
    /** « avec rentrées » : dit après le pourcentage que la barre claire atteint, rentrées prévues comprises */
    withIncome?: string;
    sub?: string; note?: GaugeNote; links?: InstallmentLink[];
    /** Grand Reste à vivre : « jusqu'à la paie du …, soit … par jour » et le jour du cycle */
    until?: string; day?: string;
    /** Tuile Dépenses : « sur … prévus » sans répéter le montant */
    scope?: string;
}
interface Cadence extends Gauge {
    angle: number; labels: GaugeLabels | null; unit: string; center: string; status: string; statusClass: string; cycle: string; privateCycle: boolean;
}
type Key = 'rav' | 'expenses' | 'cadence';
interface Props { rav: Ring; expenses: Ring; cadence: Cadence; open(key: Key): void; installments(group: 'late' | 'skip'): void }
function Provisional({ note }: { note?: GaugeNote }) {
    return note && <div className="cockpit-gauge-provisional" title={note.title}><PrivateText text={note.text}/></div>;
}
function detailClass(privateValue: boolean) { return 'cockpit-gauge-detail' + (privateValue ? ' privacy-blur' : ''); }
/** Montant en deux tailles : la partie entière porte le chiffre, les centimes et la devise restent discrets. */
export function SplitAmount({ text, unit }: { text: string; unit?: string }) {
    const match = /^(.*?)([.,]\d{2})(\D*)$/.exec(text);
    return <>{match ? match[1] : text}<span className="sx-amount-small">{match ? match[2] + match[3] : ''}{unit}</span></>;
}
function Tile({ id, model, open, className, badge, children }: { id: Key; model: Gauge; open: Props['open']; className: string; badge?: ReactNode; children: ReactNode }) {
    return <div className={'sx-card sx-tile clickable ' + className} data-gauge={id} aria-label={model.label} title={model.tooltip}
        tabIndex={0} role="button" onClick={() => open(id)}
        onKeyDown={e => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); open(id); } }}>
        <div className="sx-tile-label">{model.label}{badge}</div>{children}</div>;
}
const tone: Record<string, string> = { 'gauge-red': 'is-danger', 'gauge-orange': 'is-warning' };
/** Montant suivi : glisse depuis le dernier chiffre vu, avec sa pastille d'écart */
function useTracked(model: Gauge) {
    const ref = useRef<HTMLDivElement>(null);
    const value = model.figure?.value ?? null;
    const seen = useSeenFigure(model.figure?.id ?? null, value, ref);
    return {
        ref, amount: seen.shown !== null && seen.shown !== value ? formatCurrency(seen.shown) : model.amount,
        percent: (percent: number) => shownPercent(percent, seen, value),
        badge: <SeenBadge figure={seen} value={value} money={amount => formatCurrency(amount)} />,
    };
}
function Hero({ model, open }: { model: Ring; open: Props['open'] }) {
    const tracked = useTracked(model);
    const percent = tracked.percent(model.percent);
    const planned = model.planned != null && model.planned > percent ? model.planned : null;
    return <Tile id="rav" model={model} open={open} className={'sx-hero ' + (tone[model.color] ?? '')} badge={tracked.badge}>
        <div ref={tracked.ref} className={'sx-hero-amount privacy-blur' + (model.negative ? ' is-negative' : '')}><SplitAmount text={tracked.amount} /></div>
        <div className="sx-hero-until privacy-blur">{model.until ?? model.detail}</div>
        <div className="sx-bar sx-hero-bar" title={model.plannedTitle || undefined}>
            {planned != null && <span className="sx-bar-planned" style={{ width: planned + '%' }} />}
            <span className="sx-bar-fill" style={{ width: percent + '%' }} /></div>
        <div className="sx-hero-foot"><span className={detailClass(model.privateDetail)}>{model.percent}{percentSign()}{planned != null && model.withIncome ? ` (${planned}${percentSign()} ${model.withIncome})` : ''} {model.until ? model.detail : ''}</span>
            {model.day && <span>{model.day}</span>}</div>
        {model.note && <div className="sx-tile-sub privacy-blur" title={model.note.title}>{model.note.text}</div>}
        <Provisional note={model.provisional} />
    </Tile>;
}
function Expenses({ model, open }: { model: Ring; open: Props['open'] }) {
    const tracked = useTracked(model);
    return <Tile id="expenses" model={model} open={open} className="sx-tile-expenses" badge={tracked.badge}>
        <div ref={tracked.ref} className="sx-tile-value privacy-blur"><SplitAmount text={tracked.amount} /></div>
        <div className={detailClass(model.privateDetail)}>{model.scope ?? model.detail}</div>
        <div className="sx-bar sx-tile-bar">{model.planned != null && <span className="sx-bar-planned" style={{ width: model.planned + '%' }} />}
            <span className="sx-bar-fill" style={{ width: tracked.percent(model.percent) + '%' }} /></div>
        <Provisional note={model.provisional} />
    </Tile>;
}
export function GaugeCards({ rav, expenses, cadence, open }: Props) {
    const ready = useGaugeAnimation();
    return <><Hero model={rav} open={open} />
        <Expenses model={expenses} open={open} />
        <Tile id="cadence" model={cadence} open={open} className="sx-tile-cadence">
            <div className="sx-tile-gauge" aria-hidden="true"><AnalogGauge needleAngle={cadence.angle} id="cadenceTile" labels={cadence.labels} animated={ready} compact /></div>
            <div className="sx-tile-value privacy-blur"><SplitAmount text={cadence.amount} unit={cadence.unit} /></div>
            <div className="cockpit-gauge-detail privacy-blur">{cadence.center}</div>
            <div className={'sx-status ' + cadence.statusClass}>{cadence.status}</div>
            <Provisional note={cadence.provisional} />
        </Tile></>;
}
export function mountGaugeCards(host: HTMLElement, props: Props) { renderContainer(host, <GaugeCards {...props} />); }

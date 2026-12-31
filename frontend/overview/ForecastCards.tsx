import {PrivateText} from '../common/privateText';
import {EmojiIcon} from '../layout/IconText';
import {LineIcon} from '../layout/LineIcon';
import {flushSync} from 'react-dom';
import {containerRoot} from '../containerRoot';

interface Card {
    key:'income'|'fixed'|'variable'|'remaining'; icon:string; label:string; hint:string;
    value:string; tooltip:string; color:string; balance?:{label:string;short?:string;value:string};
}
interface Props {cards:Card[]; select(key:Card['key']):void}

export function ForecastCards({cards,select}:Props) {
    return <>{cards.map(card => <div key={card.key} role="button" tabIndex={0}
        className={'cockpit-forecast-kpi-card kpi-' + card.key + ' clickable'} title={card.tooltip}
        onClick={() => select(card.key)} onKeyDown={event => {
            if (event.key === 'Enter' || event.key === ' ') {event.preventDefault(); select(card.key);}
        }}>
        <div className="cockpit-forecast-kpi-top"><span className="cockpit-forecast-kpi-icon"><EmojiIcon emoji={card.icon}/></span>{' '}
            <span className="cockpit-forecast-kpi-label">{card.label}</span></div>
        <div className={'cockpit-forecast-kpi-val ' + card.color + ' privacy-blur'}>{card.value}</div>
        <div className="cockpit-forecast-kpi-sub"><PrivateText text={card.hint}/>
            {card.balance && <> • {card.balance.short ? card.balance.short + ' ' : ''}<span className="privacy-blur" title={card.balance.label}>{card.balance.value}</span></>}
        </div>
    </div>)}</>;
}

interface Header {
    titleKey:string; title:string; byPeriod:boolean; badge:string; monthHint:string;
    seasonBadge:{kind:string;text:string}; seasonTooltip:string; simulatorLabel:string;
    simulatorEnabled:boolean; openSimulator():void;
}

export function mountForecastLoading(host:HTMLElement, failed = false) {
    const t = (key:string, fallback:string) => window.i18n?.t?.(key) || fallback;
    flushSync(() => containerRoot(host).render(<div className="cockpit-forecast-loading"
        style={{textAlign:'center',padding:16,color:'var(--text-muted)'}}>{failed
            ? t('cockpit_forecast_unavailable', 'Prévision indisponible pour le moment.')
            : <><LineIcon name="hourglass"/> {t('cockpit_forecast_loading', 'Chargement des prévisions...')}</>}</div>));
}

export function ForecastPanel({header,cards,select}: Props & {header:Header}) {
    return <>
        <div className="cockpit-forecast-header">
            <div className="cockpit-forecast-title-group">
                <h3 className="cockpit-forecast-main-title"><LineIcon name="sparkle"/> <span data-i18n={header.titleKey}>{header.title}</span></h3>
                <span className={'cockpit-forecast-month-badge' + (header.byPeriod ? ' is-period' : '')} title={header.monthHint}>{header.badge}</span>
                <span className={'cockpit-forecast-season-badge badge-' + header.seasonBadge.kind} title={header.seasonTooltip}>{header.seasonBadge.text}</span>
            </div>
            <button className={'cockpit-forecast-sim-btn' + (header.simulatorEnabled ? '' : ' sim-disabled')}
                onClick={header.openSimulator} title={header.simulatorLabel}><span>{header.simulatorLabel}</span>{' '}<span>→</span></button>
        </div>
        <div className="cockpit-forecast-kpi-grid"><ForecastCards cards={cards} select={select}/></div>
    </>;
}

export function mountForecastCards(host:HTMLElement, header:Header, cards:Card[], select:Props['select']) {
    flushSync(() => containerRoot(host).render(<ForecastPanel header={header} cards={cards} select={select}/>));
}

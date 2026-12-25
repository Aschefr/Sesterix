import {PrivateText} from '../common/privateText';
export interface PointLink {
    view: string;
    focus?: {year?: number; template_ids?: number[]; tx_ids?: number[]};
}
export interface PointLine {text: string; sub?: string; value?: string; tone?: string; link?: PointLink}
interface SummaryProps {
    title: string; period: string; text: string; meta?: string; open: boolean; details: PointLine[];
    detailsLabel: string; deepenLabel?: string; toggle(): void; deepen(): void; follow(link: PointLink): void;
}
export function PointSummary(props: SummaryProps) {
    const {details, open} = props;
    return <>
        <div className="ov-point-head"><h3 className="ov-point-title"><span className="ov-point-dot" aria-hidden="true"/>{props.title}</h3>
            <span className="ov-point-period">{props.period}</span></div>
        <p className="ov-point-text privacy-blur">{props.text}</p>
        {props.meta && <p className="ov-point-meta">{props.meta}</p>}
        <div className="ov-point-actions">
            {details.length > 0 && <button type="button" className="ov-point-btn" aria-expanded={open} aria-controls="ovPointDetails" onClick={props.toggle}>{props.detailsLabel}</button>}
            {props.deepenLabel && <button type="button" className="ov-point-btn" onClick={props.deepen}>{props.deepenLabel}</button>}
        </div>
        <ul className="ov-point-details" id="ovPointDetails" hidden={!open}>{details.map((line, index) => {
            const {link} = line;
            const go = link && (() => props.follow(link));
            return <li key={index} className={'ov-point-row' + (line.tone ? ' is-' + line.tone : '') + (link ? ' is-link' : '')}
                role={link && 'button'} tabIndex={link && 0} data-point-link={link && index} onClick={go}
                onKeyDown={go && (event => { if (event.key === ' ' || event.key === 'Enter') {event.preventDefault(); go();} })}>
                <span className="ov-point-row-main"><span className="ov-point-row-text"><PrivateText text={line.text}/></span>
                    {line.sub && <span className="ov-point-row-sub"><PrivateText text={line.sub}/></span>}</span>
                {line.value && <span className="ov-point-row-value privacy-blur">{line.value}</span>}
            </li>;
        })}</ul>
    </>;
}

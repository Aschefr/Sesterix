import {PrivateText} from '../common/privateText';
import {useState} from 'react';
import {askReview,ReviewFrame} from './MaintenanceReview';
import type {TypePreview,CategoryPreview} from './maintenanceActions';
import type {CategoryFix} from './MisplacedDetail';

const t=(key:string) => window.i18n.t(key);
type Decision={fixes:CategoryFix[];syncAll:boolean};
export function TypeReview({preview,finish}:{preview:TypePreview;finish(value:string[] | null):void}) {
    const [move,setMove]=useState(() => preview.affected_categories.map(() => true));
    const shared=preview.affected_categories.filter(category => category.shared);
    const automatic=preview.affected_categories.filter(category => !category.shared);
    return <ReviewFrame title={t('maintenance_fix_preview')} t={t} finish={ok => finish(ok ? [
        ...automatic.map(category => category.name),
        ...preview.affected_categories.filter((category,index) => category.shared && move[index]).map(category => category.name),
    ] : null)}><div style={{maxHeight:'60vh',overflowY:'auto'}}>
        <h4>{t('maintenance_summary')}</h4><p>{preview.count} {t('maintenance_summary_desc')}</p>
        {!!preview.sample?.length && <table className="data-table"><tbody>{preview.sample.slice(0,5).map(tx =>
            <tr key={tx.id}><td>{tx.date_operation}</td><td><PrivateText text={tx.description}/></td><td>{tx.category}</td><td><span className="privacy-blur">{formatCurrency(tx.amount)}</span></td></tr>
        )}</tbody></table>}
        {!!shared.length && <><h4>{t('maintenance_cat_choice')}</h4><p>{t('maintenance_cat_choice_desc')}</p>
            {preview.affected_categories.map((category,index) => category.shared && <fieldset key={category.name}><legend>{category.name}</legend>
                {[true,false].map(selected => <label key={String(selected)}><input type="radio" name={'cat_'+category.name}
                    checked={move[index]===selected} onChange={() => setMove(previous => previous.map((same,i) => i===index ? selected : same))}/>
                    {t(selected?'maintenance_cat_move':'maintenance_cat_keep')}</label>)}</fieldset>)}</>}
        {!!automatic.length && <p>{t('maintenance_auto_move')} · {automatic.map(category => category.name).join(', ')}</p>}
    </div></ReviewFrame>;
}
export function CategoryReview({preview,finish}:{preview:CategoryPreview;finish(value:Decision | null):void}) {
    const categories=preview.categories || [];
    const [types,setTypes]=useState(() => categories.map(category => category.suggested_type));
    const [syncAll,setSyncAll]=useState(true);
    return <ReviewFrame title={t('maintenance_misplaced_cats_title')} t={t}
        finish={ok => finish(ok ? {fixes:categories.map((category,i) => ({category:category.name,new_type:types[i]})),syncAll} : null)}>
        <div style={{maxHeight:'60vh',overflowY:'auto'}}>
            <p>{preview.count} {t('maintenance_misplaced_cats_summary')}</p>
            {categories.map((category,index) => <fieldset key={category.name}><legend>{category.name}</legend>
                <p>{category.reason} · {category.total_txs} op. · {category.templates_count} {t('nav_recurrences')}</p>
                {[category.suggested_type,category.current_type].map((value,i) => <label key={value}><input name={'misplaced_cat_'+index} type="radio"
                    checked={types[index]===value} onChange={() => setTypes(previous => previous.map((type,j) => j===index ? value : type))}/>
                    {t(i===0?'maintenance_misplaced_cats_reclassify_to':'maintenance_misplaced_cats_keep').replace('{type}',t('type_'+value))}</label>)}
                {!!category.sample?.length && <table className="data-table"><tbody>{category.sample.map((tx,i) =>
                    <tr key={i}><td>{tx.date}</td><td><PrivateText text={tx.description}/></td><td><span className="privacy-blur">{formatCurrency(tx.amount)}</span></td></tr>)}</tbody></table>}
            </fieldset>)}
            <label><input id="misplacedCatSyncAllTx" type="checkbox" checked={syncAll} onChange={event => setSyncAll(event.currentTarget.checked)}/>
                {t('maintenance_misplaced_cats_sync_all_mismatches').replace('{count}',String(preview.total_tx_mismatches || 0))}</label>
        </div>
    </ReviewFrame>;
}
export const reviewTypes=(preview:TypePreview) => askReview<string[]>(finish => <TypeReview preview={preview} finish={finish}/>);
export const reviewCategories=(preview:CategoryPreview) => askReview<Decision>(finish => <CategoryReview preview={preview} finish={finish}/>);

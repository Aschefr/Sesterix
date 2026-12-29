interface Option { value: string; label: string }
interface Account { id: number; name: string; is_closed?: boolean }
interface Category { name: string; type: string; is_closed?: boolean }

export function accountOptions(accounts: Account[], selected: string, mobile: boolean, closedSuffix: string): Option[] {
    const active = accounts.filter(account => !account.is_closed || String(account.id) === selected);
    const options = active.map(account => ({ value:String(account.id), label:account.name + (account.is_closed ? closedSuffix : '') }));
    return mobile ? [{ value:'', label:'—' }, ...options] : options;
}

export function categoryOptions(categories: Category[], type: string, selected: string, blank: string, matches: (name: string) => boolean): Option[] {
    // Une assurance ou un prêt sans récurrence garde sa catégorie de charge fixe, à côté des catégories variables
    const suits = (category: Category) => !type || type === 'neutral' || category.type === type
        || (category.name === selected && category.type === 'expense_fixed' && type === 'expense_var');
    const visible = categories.filter(category => suits(category)
        && (category.name === selected || (!category.is_closed && matches(category.name))));
    return [{ value:'', label:blank }, ...visible.map(({name}) => ({ value:name, label:name }))];
}

export function OperationOptions({ options }: { options: Option[] }) {
    return <>{options.map(({value, label}) => <option key={value} value={value}>{label}</option>)}</>;
}

/** Type enregistré : une dépense dans une catégorie de charge fixe est une charge fixe, même sans récurrence. */
export function savedType(type: string, category: string, categories: Category[]) {
    return type === 'expense_var' && categories.some(({name, type: kind}) => name === category && kind === 'expense_fixed') ? 'expense_fixed' : type;
}

export function inferOperationType(from: string, to: string, crossTarget: string, recurrent: boolean, limited: boolean) {
    if (from && (to || crossTarget)) return 'transfer';
    if (to) return 'income';
    if (from) return recurrent && !limited ? 'expense_fixed' : 'expense_var';
    return 'neutral';
}

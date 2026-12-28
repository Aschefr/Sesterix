import {ignoredInReview} from './review';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, within } from 'storybook/test';
import fr from '../../static/i18n/fr.json';
import { BankSyncScreen, type ConnectionsProps } from './BankSyncScreen';

const services: ConnectionsProps = {
    connections: [], unlocked: false, t: key => (fr as Record<string, string>)[key] ?? key,
    add: fn(), importFile: fn(), sync: fn(), statement: fn(), mapping: fn(), remove: fn(),
    copy: fn(), mail: fn(), issue: fn(), diagnostics: fn(),
};
export default { title: 'Écrans/Synchronisation bancaire', component: BankSyncScreen, args: { services, syncAll: fn() } } satisfies Meta<typeof BankSyncScreen>;
type Story = StoryObj<typeof BankSyncScreen>;
export const Empty: Story = {
    play: async ({ canvas, args, userEvent }) => {
        const section = canvas.getByText(fr.bank_sync_empty_state).parentElement!;
        await userEvent.click(within(section).getByRole('button', { name: fr.bank_link_add_btn }));
        await expect(args.services.add).toHaveBeenCalledOnce();
    },
};
export const ConnectionStates: Story = {
    args: { services: { ...services, unlocked: true, connections: [
        { id: 1, backend: 'demo', label: 'Compte personnel', last_sync_status: 'error', last_error: 'Coffre verrouillé' },
        { id: 2, backend: 'demo', label: 'Association', last_sync_status: '2fa_required' },
        { id: 3, backend: 'demo', label: 'Épargne', last_error: 'Erreur de synchronisation' },
    ] } },
    play: async ({ canvas, args, userEvent }) => {
        await expect(canvas.getByText(fr.bank_sync_status_connected)).toBeVisible();
        await expect(canvas.getByText(fr.bank_sync_status_error)).toBeVisible();
        await userEvent.click(canvas.getByRole('button', { name: fr.bank_sync_btn_validate_2fa }));
        await expect(args.services.sync).toHaveBeenCalledWith(2);
        const connection = within(canvas.getByRole('heading', {name:'Épargne'}).closest<HTMLElement>('.bank-connection-item')!);
        await userEvent.click(connection.getByRole('button', {name:fr.diag_btn_copy}));
        await expect(args.services.copy).toHaveBeenCalledWith('Erreur connexion bancaire: demo - ' + fr.bank_sync_error_default);
        await userEvent.click(connection.getByRole('button',{name:fr.diag_btn_issue}));
        await expect(args.services.issue).toHaveBeenCalledWith('Erreur connexion bancaire: demo');
        await userEvent.click(connection.getByRole('button', {name:fr.diag_btn_diag}));
        await expect(args.services.diagnostics).toHaveBeenCalledOnce();
        await userEvent.click(connection.getByRole('button', {name:fr.bank_sync_statement_btn}));
        await expect(args.services.statement).toHaveBeenCalledWith(3);
        await userEvent.click(connection.getByRole('button', {name:fr.bank_sync_sync_btn}));
        await expect(args.services.sync).toHaveBeenCalledWith(3);
        await userEvent.click(connection.getByTitle(fr.bank_sync_delete_btn));
        await expect(args.services.remove).toHaveBeenCalledWith(3);
        await userEvent.click(canvas.getByRole('button', {name:fr.btn_import_statement}));
        await expect(args.services.importFile).toHaveBeenCalledOnce();
    },
};

export const OpenMapping: Story = {
    args:{services:{...services,connections:[{id:7,backend:'demo',label:'Épargne'}]}},
    play:async ({canvas,args,userEvent}) => {
        await userEvent.click(canvas.getByRole('button',{name:fr.bank_sync_mapping_btn}));
        await expect(args.services.mapping).toHaveBeenCalledWith(7);
    },
};

export const PendingStatementItems: StoryObj = {
    render: () => <ul>{[
        {description:'Autorisation carte',is_coming:true,is_reconciled:true,already_reconciled:true},
        {description:'Débit déjà rapproché',is_reconciled:true,already_reconciled:true},
        {description:'Dépôt à vérifier'},
        {description:'Dépôt exclu',_excluded:true},
    ].filter(tx => !ignoredInReview(tx)).map(tx => <li key={tx.description}>{tx.description}</li>)}</ul>,
    play: async ({canvas}) => {
        await expect(canvas.getAllByRole('listitem').map(row => row.textContent)).toEqual(['Autorisation carte','Dépôt à vérifier']);
    },
};

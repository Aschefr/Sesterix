import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn } from 'storybook/test';
import fr from '../../static/i18n/fr.json';
import { TransactionColumns, transactionColumnSettings } from './TransactionColumns';

const config = { enable_org_mode: true, enable_attachments: 'true' };
export default { title: 'Opérations/Colonnes', component: TransactionColumns, args: {
    open: true, onClose: fn(), view: 'timeline', config, settings: transactionColumnSettings(config, '{"dateSaisie":true,"slip":true}'),
    t: key => (fr as Record<string,string>)[key] ?? key, toggle: fn(), widths: {wide: {cat: 200}}, resetWidths: fn(),
} } satisfies Meta<typeof TransactionColumns>;
export const PersonalPreferences: StoryObj<typeof TransactionColumns> = {
    render: function Interactive(args) {
        const [open, setOpen] = useState(true);
        const [settings, setSettings] = useState(args.settings);
        return <TransactionColumns {...args} open={open} onClose={() => setOpen(false)} settings={settings} toggle={(key, checked) => { args.toggle(key, checked); setSettings({ ...settings, [key]: checked }); }} />;
    },
    play: async ({ canvas, userEvent, args }) => {
        await expect(canvas.getByLabelText(fr.col_date_entry)).toBeChecked();
        await expect(canvas.queryByLabelText(fr.col_slip)).toBeNull();
        await expect(canvas.getByLabelText(fr.col_created_by)).not.toBeChecked();
        await userEvent.click(canvas.getByLabelText(fr.col_attachments));
        await expect(args.toggle).toHaveBeenCalledWith('attachments', false);
        await userEvent.click(canvas.getByRole('button', { name: fr.cols_reset_widths }));
        await expect(args.resetWidths).toHaveBeenCalled();
        await userEvent.click(canvas.getAllByRole('button', { name: fr.btn_close }).at(-1)!);
        await expect(canvas.queryByRole('dialog')).toBeNull();
    },
};

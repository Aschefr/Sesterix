import type {Meta, StoryObj} from '@storybook/react-vite';
import {expect, fn, waitFor} from 'storybook/test';
import fr from '../../static/i18n/fr.json';
import {SmartLabelsPanel} from './SmartLabelsPanel';
import {smartLabels} from './smartLabels';

const actions: typeof smartLabels = {
    ...smartLabels, state:'ready',
    exceptions:[{id:17,raw_pattern:'CB <TRAM>',clean_description:'Tram',is_multi_category:true},{id:18,raw_pattern:'FRAIS TEST',is_ignored:true}],
    addException:fn(async () => true), removeException:fn(async () => {}),
};
export default {
    title:'Configuration/Noms des opérations bancaires',component:SmartLabelsPanel,args:{actions},
    beforeEach() {
        const original = window.i18n;
        window.i18n = {...original,t:key => (fr as Record<string,string>)[key] ?? key} as typeof original;
        return () => { window.i18n = original; };
    },
} satisfies Meta<typeof SmartLabelsPanel>;

export const Exceptions: StoryObj<typeof SmartLabelsPanel> = {
    play:async ({canvas,userEvent}) => {
        await expect(canvas.getAllByRole('listitem')).toHaveLength(2);
        await userEvent.click(canvas.getByRole('button',{name:`${fr.btn_delete} CB <TRAM>`}));
        await expect(actions.removeException).toHaveBeenCalledWith(actions.exceptions[0]);
        const raw = canvas.getByRole('textbox',{name:fr.smart_label_raw_pattern});
        await userEvent.type(raw,'BAZAR');
        await userEvent.type(canvas.getByRole('textbox',{name:fr.smart_label_clean_desc}),'Bazar central{Enter}');
        await expect(actions.addException).toHaveBeenCalledWith('multi','BAZAR','Bazar central');
        await waitFor(() => expect(raw).toHaveValue(''));
        await userEvent.selectOptions(canvas.getByRole('combobox',{name:fr.label_exceptions_title}),'ignore');
        await expect(canvas.queryByRole('textbox',{name:fr.smart_label_clean_desc})).toBeNull();
        await userEvent.type(raw,'FRAIS{Enter}');
        await expect(actions.addException).toHaveBeenLastCalledWith('ignore','FRAIS','');
    },
};

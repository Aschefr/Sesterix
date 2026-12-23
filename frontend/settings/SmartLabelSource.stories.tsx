import type {Meta, StoryObj} from '@storybook/react-vite';
import {expect} from 'storybook/test';
import {SmartLabelSource} from './SmartLabelSource';

export default {title:'Réglages/Origine du libellé', component:SmartLabelSource,
    args:{result:{source:'history',confidence:0.879},labels:{gateway:'Intermédiaire de paiement',operations:'Opérations',old:'Ancien nom'}},
} satisfies Meta<typeof SmartLabelSource>;
export const History: StoryObj<typeof SmartLabelSource> = {
    play:async ({canvas}) => {
        await expect(canvas.getByText('Opérations (88%)')).toHaveStyle({color:'rgb(14, 165, 233)'});
    },
};
export const Gateway: StoryObj<typeof SmartLabelSource> = {
    args:{result:{source:'rule',is_gateway:true}},
    play:async ({canvas}) => {await expect(canvas.getByText('Intermédiaire de paiement')).toBeVisible();},
};

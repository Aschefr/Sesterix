import type {Preview} from '@storybook/react-vite';
import {watchPrivacy} from './privacyGuard';

let finish: () => string[] = () => [];

const preview: Preview = {
    beforeEach: ({parameters}) => { finish = watchPrivacy(parameters.privacyExample); },
    afterEach: () => {
        const readable = finish();
        if (readable.length) throw new Error('Montants lisibles en mode privé :\n' + readable.join('\n'));
    },
};
export default preview;

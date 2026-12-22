import type {formatHistoryLabel} from '../common/format';

import { colon } from '../locale/punctuation';
export const historyActions = ['undo', 'redo'] as const;
export type HistoryAction = typeof historyActions[number];
type Label = Parameters<typeof formatHistoryLabel>[0];
export interface HistoryStatus {
    can_undo: boolean;
    can_redo: boolean;
    undo?: Label;
    redo?: Label;
}

export class HeaderHistoryState {
    private buttons = {
        undo: {enabled: false, title: 'Annuler'},
        redo: {enabled: false, title: 'Rétablir'},
    };
    private listeners = new Set<() => void>();

    snapshot = () => this.buttons;
    subscribe = (listener: () => void) => {
        this.listeners.add(listener);
        return () => { this.listeners.delete(listener); };
    };

    update(status: HistoryStatus, translate: (key: string) => string, format: typeof formatHistoryLabel) {
        const button = (action: HistoryAction) => ({
            enabled: status[`can_${action}`],
            title: status[`can_${action}`] && status[action]
                ? `${translate(`history_${action}_prefix`)}${colon()}${format(status[action])}`
                : translate(`history_nothing_to_${action}`),
        });
        this.buttons = {undo: button('undo'), redo: button('redo')};
        this.listeners.forEach(listener => listener());
    }
}

import {columnKeys, type Column} from './columnPreferences';

// Largeurs (px) des colonnes du Journal et de l'Historique. La description prend la place restante ; les autres ont une
// largeur par défaut selon la place disponible, que l'utilisateur peut changer en faisant glisser le bord d'un en-tête.
// Les largeurs choisies sont retenues par profil et par classe de place disponible : un réglage fait sur un grand
// écran ne s'impose pas à un écran plus étroit, ni au Journal quand le résumé des comptes est ouvert à côté.
export type WidthClass = 'narrow' | 'medium' | 'wide';
export type ColumnWidths = Partial<Record<Column, number>>;
export type CustomWidths = Partial<Record<WidthClass, ColumnWidths>>;
export interface LedgerLayout { cols?: Partial<Record<Column, boolean>>; widths: CustomWidths }

export const widthClasses: WidthClass[] = ['narrow', 'medium', 'wide'];
// Largeur du tableau : jusqu'à ~900 px (fenêtre étroite, ou résumé ouvert à droite), puis confortable, puis large
export function widthClass(tablePx: number): WidthClass {
    return tablePx < 900 ? 'narrow' : tablePx < 1200 ? 'medium' : 'wide';
}

// Avec « Depuis » et « Vers », le tableau tient dans ~900 px en classe « medium »
const medium: Record<Column, number> = {
    dateSaisie: 106, date: 106, desc: 0, type: 104, cat: 128, amount: 92, budget: 116, depuis: 116, vers: 116,
    recurrence: 90, slip: 80, attachments: 56, createdBy: 110, modifiedBy: 110, recon: 120,
};
export const defaultWidths: Record<WidthClass, Record<Column, number>> = {
    narrow: {...medium, type: 96, cat: 116, budget: 96, depuis: 84, vers: 84, createdBy: 96, modifiedBy: 96},
    medium,
    wide: {...medium, cat: 168, budget: 140, depuis: 140, vers: 140},
};
export const descMin: Record<WidthClass, number> = {narrow: 120, medium: 140, wide: 180};
export const ACTIONS_WIDTH = 84;
export const MIN_WIDTH = 48;
export const MAX_WIDTH = 480;
export const KEY_STEP = 12;

export function clampWidth(px: number) {
    return Math.round(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, px)));
}

const resizable = (key: string): key is Column => key !== 'desc' && (columnKeys as string[]).includes(key);

// Largeurs appliquées : celles par défaut de la classe, puis celles choisies
export function columnWidths(cls: WidthClass, custom: CustomWidths = {}): Record<Column, number> {
    return {...defaultWidths[cls], ...custom[cls]};
}

// Réglage enregistré (colonnes affichées et largeurs) ; tout ce qui est illisible ou hors bornes est ignoré
export function parseLedgerLayout(stored: unknown): LedgerLayout {
    let saved: {cols?: unknown; widths?: unknown} = {};
    try { saved = JSON.parse(typeof stored === 'string' && stored ? stored : '{}') ?? {}; } catch { /* réglage illisible : valeurs par défaut */ }
    const widths: CustomWidths = {};
    const byClass = saved.widths && typeof saved.widths === 'object' ? saved.widths as Record<string, unknown> : {};
    for (const cls of widthClasses) {
        const entries = Object.entries(byClass[cls] && typeof byClass[cls] === 'object' ? byClass[cls] as Record<string, unknown> : {})
            .filter(([key, px]) => resizable(key) && typeof px === 'number' && Number.isFinite(px))
            .map(([key, px]) => [key, clampWidth(px as number)]);
        if (entries.length) widths[cls] = Object.fromEntries(entries);
    }
    const cols = saved.cols && typeof saved.cols === 'object'
        ? Object.fromEntries(Object.entries(saved.cols).filter(([key, shown]) => (columnKeys as string[]).includes(key) && typeof shown === 'boolean')) : undefined;
    return cols && Object.keys(cols).length ? {cols, widths} : {widths};
}

// Une largeur choisie (ou rendue à sa valeur par défaut avec null) pour une classe
export function withWidth(layout: LedgerLayout, cls: WidthClass, column: Column, px: number | null): LedgerLayout {
    const current = {...layout.widths[cls]};
    if (px === null || column === 'desc') delete current[column];
    else current[column] = clampWidth(px);
    const widths = {...layout.widths, [cls]: current};
    if (!Object.keys(current).length) delete widths[cls];
    return {...layout, widths};
}

export function hasCustomWidths(custom: CustomWidths = {}) {
    return widthClasses.some(cls => Object.keys(custom[cls] ?? {}).length > 0);
}

// Bord qui porte la poignée. La description absorbe la différence : les colonnes placées avant elle se règlent par
// leur bord droit, celles placées après par leur bord gauche, pour que le bord suive toujours le pointeur
export function resizeEdge(column: Column, settings: Record<string, boolean>): 'start' | 'end' | null {
    if (column === 'desc' || !settings[column]) return null;
    if (!settings.desc) return 'end';
    return columnKeys.indexOf(column) < columnKeys.indexOf('desc') ? 'end' : 'start';
}

// Nouvelle largeur pendant un glissement de dx pixels vers la droite
export function draggedWidth(edge: 'start' | 'end', startPx: number, dx: number) {
    return clampWidth(edge === 'end' ? startPx + dx : startPx - dx);
}

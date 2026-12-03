import { describe, expect, it } from 'vitest';
import { TEXTS } from './i18n.js';
import { transportButtons } from './transport.js';

const cards = (lang: 'en' | 'es', playing: boolean) =>
  transportButtons(TEXTS[lang], playing).map((button) => button.card);

describe('transportButtons', () => {
  it('cards say what each button does and its shortcut, in the page language', () => {
    expect(cards('es', true)).toEqual([
      'Reiniciar el recorrido',
      'Paso anterior · ←',
      'Reiniciar este paso · R',
      'Pausar · Espacio',
      'Paso siguiente · →',
    ]);
    expect(cards('en', true)[3]).toBe('Pause · Space');
  });

  it('the play/pause card follows the state', () => {
    expect(cards('en', false)[3]).toBe('Play · Space');
    expect(cards('en', true)[3]).toBe('Pause · Space');
  });
});

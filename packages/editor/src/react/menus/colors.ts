import { BLOCK_COLORS, type BlockColor } from '../../schema/constants.js';
import type { EditorMessageKey } from '../messages.js';

export const COLOR_LABEL: Record<BlockColor, EditorMessageKey> = {
  gray: 'color.gray',
  brown: 'color.brown',
  orange: 'color.orange',
  yellow: 'color.yellow',
  green: 'color.green',
  blue: 'color.blue',
  purple: 'color.purple',
  pink: 'color.pink',
  red: 'color.red',
};
export { BLOCK_COLORS };

import {
  ChevronRight,
  Code,
  Database,
  Kanban,
  Sheet,
  FileText,
  Heading1,
  Heading2,
  Heading3,
  Image,
  Lightbulb,
  Link2,
  List,
  ListChecks,
  ListOrdered,
  ListTree,
  Minus,
  Paperclip,
  Quote,
  Table,
  Type,
  type LucideIcon,
} from 'lucide-react';

// 06 §4.3 Lucide 1.75px 선. 블록 메뉴·슬래시 메뉴 아이콘
const ICONS: Record<string, LucideIcon> = {
  type: Type,
  'heading-1': Heading1,
  'heading-2': Heading2,
  'heading-3': Heading3,
  list: List,
  'list-ordered': ListOrdered,
  'list-checks': ListChecks,
  'chevron-right': ChevronRight,
  quote: Quote,
  lightbulb: Lightbulb,
  link: Link2,
  minus: Minus,
  image: Image,
  paperclip: Paperclip,
  code: Code,
  table: Table,
  'file-text': FileText,
  'list-tree': ListTree,
  sheet: Sheet,
  kanban: Kanban,
  database: Database,
};

export function BlockIcon({ name, size = 18 }: { name: string; size?: number }) {
  const I = ICONS[name] ?? Type;
  return <I aria-hidden size={size} strokeWidth={1.75} />;
}

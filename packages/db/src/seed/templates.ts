import type { MinimalBlock } from '@libro/shared';

// TPL-01 기본 템플릿 5종 (ko/en). 시드와 서버(ensureBuiltinTemplates)가 같이 쓴다. 변수: {{오늘}}/{{today}}, {{나}}/{{me}}

const h = (level: 1 | 2 | 3, text: string): MinimalBlock => ({
  type: 'heading',
  attrs: { level },
  content: [{ type: 'text', text }],
});
const p = (text: string): MinimalBlock =>
  text ? { type: 'paragraph', content: [{ type: 'text', text }] } : { type: 'paragraph' };

export interface BuiltinTemplate {
  key: string;
  icon: string;
  ko: { name: string; description: string; title: string; blocks: MinimalBlock[] };
  en: { name: string; description: string; title: string; blocks: MinimalBlock[] };
}

export const BUILTIN_TEMPLATES: BuiltinTemplate[] = [
  {
    key: 'meeting',
    icon: '📝',
    ko: {
      name: '회의록',
      description: '안건·결정 사항·할 일',
      title: '{{오늘}} 회의록',
      blocks: [
        p('작성자: {{나}}'),
        h(2, '참석자'),
        p(''),
        h(2, '안건'),
        p(''),
        h(2, '결정 사항'),
        p(''),
        h(2, '할 일'),
        p(''),
      ],
    },
    en: {
      name: 'Meeting notes',
      description: 'Agenda, decisions, action items',
      title: 'Meeting notes {{today}}',
      blocks: [
        p('Author: {{me}}'),
        h(2, 'Attendees'),
        p(''),
        h(2, 'Agenda'),
        p(''),
        h(2, 'Decisions'),
        p(''),
        h(2, 'Action items'),
        p(''),
      ],
    },
  },
  {
    key: 'weekly_report',
    icon: '📊',
    ko: {
      name: '주간 업무 보고',
      description: '지난주·이번 주·이슈',
      title: '주간 업무 보고 ({{오늘}})',
      blocks: [
        p('보고자: {{나}}'),
        h(2, '지난주 한 일'),
        p(''),
        h(2, '이번 주 할 일'),
        p(''),
        h(2, '이슈·요청'),
        p(''),
      ],
    },
    en: {
      name: 'Weekly report',
      description: 'Last week, this week, issues',
      title: 'Weekly report ({{today}})',
      blocks: [
        p('Reporter: {{me}}'),
        h(2, 'Last week'),
        p(''),
        h(2, 'This week'),
        p(''),
        h(2, 'Issues and requests'),
        p(''),
      ],
    },
  },
  {
    key: 'proposal',
    icon: '🗺️',
    ko: {
      name: '기획서',
      description: '배경·목표·범위·일정',
      title: '기획서',
      blocks: [
        h(2, '배경'),
        p(''),
        h(2, '목표'),
        p(''),
        h(2, '범위'),
        p(''),
        h(2, '일정'),
        p(''),
        h(2, '담당'),
        p('{{나}}'),
      ],
    },
    en: {
      name: 'Proposal',
      description: 'Background, goals, scope, schedule',
      title: 'Proposal',
      blocks: [
        h(2, 'Background'),
        p(''),
        h(2, 'Goals'),
        p(''),
        h(2, 'Scope'),
        p(''),
        h(2, 'Schedule'),
        p(''),
        h(2, 'Owner'),
        p('{{me}}'),
      ],
    },
  },
  {
    key: 'incident',
    icon: '🚨',
    ko: {
      name: '장애 보고서',
      description: '영향·타임라인·원인·재발 방지',
      title: '장애 보고서 {{오늘}}',
      blocks: [
        h(2, '요약'),
        p(''),
        h(2, '영향'),
        p(''),
        h(2, '타임라인'),
        p(''),
        h(2, '원인'),
        p(''),
        h(2, '재발 방지'),
        p(''),
      ],
    },
    en: {
      name: 'Incident report',
      description: 'Impact, timeline, cause, prevention',
      title: 'Incident report {{today}}',
      blocks: [
        h(2, 'Summary'),
        p(''),
        h(2, 'Impact'),
        p(''),
        h(2, 'Timeline'),
        p(''),
        h(2, 'Root cause'),
        p(''),
        h(2, 'Prevention'),
        p(''),
      ],
    },
  },
  {
    key: 'onboarding',
    icon: '🎉',
    ko: {
      name: '신규 입사자 온보딩',
      description: '첫날·첫 주·첫 달',
      title: '온보딩',
      blocks: [
        p('담당자: {{나}}'),
        h(2, '첫날'),
        p('계정 발급, 보안 교육'),
        h(2, '첫 주'),
        p(''),
        h(2, '첫 달'),
        p(''),
      ],
    },
    en: {
      name: 'New hire onboarding',
      description: 'First day, week, month',
      title: 'Onboarding',
      blocks: [
        p('Buddy: {{me}}'),
        h(2, 'First day'),
        p('Accounts, security training'),
        h(2, 'First week'),
        p(''),
        h(2, 'First month'),
        p(''),
      ],
    },
  },
];

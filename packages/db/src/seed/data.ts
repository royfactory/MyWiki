import type { MinimalBlock } from '@libro/shared';

// 05 §6 개발 시드. 이메일 도메인 sae-a.test, 비밀번호는 LIBRO_SEED_PASSWORD

export const SEED_EMAIL_DOMAIN = 'sae-a.test';
export const DEFAULT_SEED_PASSWORD = 'libro-dev-1234';
export const SEED_WORKSPACE = { name: '세아상역', slug: 'sae-a' } as const;

export const DEPARTMENTS = ['경영지원', '생산관리', '영업', 'IT'] as const;
export type Department = (typeof DEPARTMENTS)[number];

export interface SeedUser {
  handle: string;
  name: string;
  nameEn: string;
  department: Department;
  title: string;
  role: 'owner' | 'admin' | 'member';
}

export const SEED_USERS: SeedUser[] = [
  {
    handle: 'admin',
    name: '김세아',
    nameEn: 'Sea Kim',
    department: '경영지원',
    title: '대표',
    role: 'owner',
  },
  {
    handle: 'manager',
    name: '이관리',
    nameEn: 'Gwanri Lee',
    department: '경영지원',
    title: '부장',
    role: 'admin',
  },
  {
    handle: 'park.minsu',
    name: '박민수',
    nameEn: 'Minsu Park',
    department: '생산관리',
    title: '팀장',
    role: 'member',
  },
  {
    handle: 'choi.jiwon',
    name: '최지원',
    nameEn: 'Jiwon Choi',
    department: '생산관리',
    title: '대리',
    role: 'member',
  },
  {
    handle: 'seo.jihoo',
    name: '서지후',
    nameEn: 'Jihoo Seo',
    department: '생산관리',
    title: '사원',
    role: 'member',
  },
  {
    handle: 'jung.hyejin',
    name: '정혜진',
    nameEn: 'Hyejin Jung',
    department: '영업',
    title: '팀장',
    role: 'member',
  },
  {
    handle: 'kang.dongwook',
    name: '강동욱',
    nameEn: 'Dongwook Kang',
    department: '영업',
    title: '과장',
    role: 'member',
  },
  {
    handle: 'yoon.seoyeon',
    name: '윤서연',
    nameEn: 'Seoyeon Yoon',
    department: '영업',
    title: '사원',
    role: 'member',
  },
  {
    handle: 'lim.junho',
    name: '임준호',
    nameEn: 'Junho Lim',
    department: 'IT',
    title: '팀장',
    role: 'member',
  },
  {
    handle: 'han.yuna',
    name: '한유나',
    nameEn: 'Yuna Han',
    department: 'IT',
    title: '선임',
    role: 'member',
  },
  {
    handle: 'kwon.nari',
    name: '권나리',
    nameEn: 'Nari Kwon',
    department: 'IT',
    title: '사원',
    role: 'member',
  },
  {
    handle: 'oh.sungmin',
    name: '오성민',
    nameEn: 'Sungmin Oh',
    department: '경영지원',
    title: '과장',
    role: 'member',
  },
];

const h = (level: 1 | 2 | 3, text: string): MinimalBlock => ({
  type: 'heading',
  attrs: { level },
  content: [{ type: 'text', text }],
});
const p = (text: string): MinimalBlock =>
  text ? { type: 'paragraph', content: [{ type: 'text', text }] } : { type: 'paragraph' };

export interface SeedPage {
  title: string;
  icon: string;
  blocks: MinimalBlock[];
  /** false = 상속 끊기 (PERM-03) */
  inherit?: false;
  /** 직접 부여. subject는 'user:<handle>' | 'group:<부서>' | 'teamspace' | 'workspace' */
  grants?: Array<{ subject: string; role: 'view' | 'comment' | 'edit' | 'full'; copied?: boolean }>;
  children?: SeedPage[];
}

export interface SeedTeamspace {
  name: string;
  icon: string;
  description: string;
  visibility: 'open' | 'closed';
  owner: string;
  /** 멤버 그룹(부서) */
  memberGroup: Department;
  pages: SeedPage[];
}

export const SEED_TEAMSPACES: SeedTeamspace[] = [
  {
    name: '경영지원',
    icon: '🏢',
    description: '인사·총무·재무 공지와 규정',
    visibility: 'open',
    owner: 'admin',
    memberGroup: '경영지원',
    pages: [
      {
        title: '회사 규정',
        icon: '📘',
        blocks: [h(1, '회사 규정'), p('세아상역 임직원이 지켜야 할 기본 규정을 모았습니다.')],
        children: [
          {
            title: '근태 규정',
            icon: '⏰',
            blocks: [
              h(2, '출퇴근'),
              p('기본 근무 시간은 09:00~18:00입니다. 유연 근무는 팀장 승인 후 사용합니다.'),
            ],
          },
          {
            title: '출장 규정',
            icon: '✈️',
            blocks: [
              h(2, '출장 신청'),
              p('출장 3일 전까지 전자결재로 신청합니다. 해외 출장은 경영지원팀과 협의합니다.'),
            ],
          },
        ],
      },
      {
        title: '인사',
        icon: '👥',
        blocks: [p('인사 관련 문서입니다.')],
        children: [
          {
            title: '인사 평가 기준 (제한)',
            icon: '🔒',
            inherit: false,
            grants: [
              { subject: 'user:admin', role: 'full', copied: true },
              { subject: 'user:manager', role: 'edit', copied: true },
            ],
            blocks: [
              h(1, '인사 평가 기준'),
              p('이 페이지는 상위 권한을 상속하지 않습니다. 경영진만 볼 수 있습니다.'),
            ],
            children: [
              {
                title: '2026 평가 일정',
                icon: '📅',
                blocks: [p('1차 평가 12월 15일, 2차 평가 12월 22일, 결과 통보 1월 5일.')],
              },
            ],
          },
        ],
      },
      {
        title: '신규 입사자 온보딩',
        icon: '🎉',
        blocks: [h(1, '환영합니다'), p('첫 주에 할 일: 계정 발급, 보안 교육, 팀 소개.')],
      },
    ],
  },
  {
    name: '생산관리',
    icon: '🏭',
    description: '생산 일정·품질·공장 운영',
    visibility: 'open',
    owner: 'park.minsu',
    memberGroup: '생산관리',
    pages: [
      {
        title: '주간 회의록',
        icon: '📝',
        blocks: [p('생산관리팀 주간 회의록 모음입니다.')],
        children: [
          {
            title: '12월 1주차 회의',
            icon: '📝',
            blocks: [h(2, '안건'), p('베트남 공장 라인 증설 일정 확인, 원단 입고 지연 대응.')],
          },
          {
            title: '12월 2주차 회의',
            icon: '📝',
            blocks: [h(2, '안건'), p('품질 검사 기준 개정안 검토, 연말 재고 실사 계획.')],
          },
        ],
      },
      {
        title: '품질 관리 매뉴얼',
        icon: '✅',
        blocks: [h(1, '품질 관리 매뉴얼'), p('봉제 불량 유형과 검사 절차를 정리합니다.')],
        children: [
          {
            title: '불량 유형',
            icon: '⚠️',
            blocks: [p('봉제 불량, 원단 불량, 염색 불량으로 나누어 기록합니다.')],
          },
        ],
      },
    ],
  },
  {
    name: '영업',
    icon: '💼',
    description: '바이어·오더·영업 자료',
    visibility: 'open',
    owner: 'jung.hyejin',
    memberGroup: '영업',
    pages: [
      {
        title: '바이어 목록',
        icon: '🌎',
        blocks: [p('주요 바이어 연락처와 담당자를 정리합니다.')],
      },
      {
        title: '영업 매뉴얼',
        icon: '📗',
        blocks: [h(1, '영업 매뉴얼'), p('오더 접수부터 선적까지의 흐름을 설명합니다.')],
        children: [
          {
            title: '오더 접수',
            icon: '📥',
            blocks: [p('바이어 PO를 받으면 24시간 안에 확인 메일을 보냅니다.')],
          },
          {
            title: '선적 일정',
            icon: '🚢',
            blocks: [p('선적 일정은 생산관리팀과 매주 화요일에 맞춥니다.')],
          },
        ],
      },
    ],
  },
  {
    name: 'IT 보안',
    icon: '🛡️',
    description: '보안 정책·사고 대응 (비공개)',
    visibility: 'closed',
    owner: 'lim.junho',
    memberGroup: 'IT',
    pages: [
      {
        title: '보안 정책',
        icon: '🔐',
        blocks: [
          h(1, '보안 정책'),
          p('비밀번호 정책, 접근 권한 검토 주기, 외부 저장장치 사용 규칙.'),
        ],
        children: [
          {
            title: '계정 관리',
            icon: '🪪',
            blocks: [p('퇴사자 계정은 퇴사 당일 비활성화합니다.')],
          },
        ],
      },
      {
        title: '사고 대응 절차',
        icon: '🚨',
        blocks: [h(2, '보고'), p('보안 사고를 발견하면 즉시 IT 보안 담당자에게 보고합니다.')],
      },
      {
        title: '업무 트래커',
        icon: '📋',
        blocks: [p('IT 보안팀 업무 데이터베이스입니다.')],
      },
    ],
  },
];

/** 개인 공간 예시 (주인만 full, 03 §19.3) */
export const SEED_PRIVATE_PAGES: Array<{ owner: string } & SeedPage> = [
  {
    owner: 'admin',
    title: '내 메모',
    icon: '🗒️',
    blocks: [p('개인 공간 메모입니다. 나만 볼 수 있습니다.')],
  },
];

/** DB 예시 (05 §6): 'IT 보안' > '업무 트래커'를 데이터베이스로 만든다 */
export const SEED_DATABASE = {
  teamspace: 'IT 보안',
  title: '업무 트래커',
  statusOptions: ['시작 전', '진행 중', '완료'],
  rows: [
    { title: '방화벽 정책 점검', status: '진행 중', assignee: 'han.yuna', due: '2026-12-20' },
    { title: '노트북 백신 업데이트', status: '시작 전', assignee: 'kwon.nari', due: '2026-12-31' },
    { title: '분기 접근 권한 검토', status: '완료', assignee: 'lim.junho', due: '2026-12-05' },
  ],
} as const;

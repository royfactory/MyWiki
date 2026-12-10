import { render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import {
  Avatar,
  Button,
  Checkbox,
  collabColorIndex,
  Dialog,
  IconButton,
  initials,
  Input,
  Menu,
  Select,
  Switch,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  ToastProvider,
  useToast,
} from '../index.js';

describe('Button', () => {
  it('클릭하면 onClick, loading이면 막고 aria-busy', async () => {
    const onClick = vi.fn();
    const { rerender } = render(<Button onClick={onClick}>저장</Button>);
    await userEvent.click(screen.getByRole('button', { name: '저장' }));
    expect(onClick).toHaveBeenCalledTimes(1);
    rerender(
      <Button onClick={onClick} loading>
        저장
      </Button>,
    );
    const b = screen.getByRole('button', { name: '저장' });
    expect(b).toHaveAttribute('aria-busy', 'true');
    await userEvent.click(b);
    expect(onClick).toHaveBeenCalledTimes(1);
  });
  it('기본 type은 button (양식 안에서 실수로 제출하지 않음)', () => {
    render(<Button>확인</Button>);
    expect(screen.getByRole('button')).toHaveAttribute('type', 'button');
  });
});

describe('IconButton', () => {
  it('label이 접근 가능한 이름이 되고 pressed는 aria-pressed', () => {
    render(<IconButton label="굵게" icon={<span>B</span>} pressed />);
    expect(screen.getByRole('button', { name: '굵게' })).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('Input · Select', () => {
  it('라벨과 오류가 연결된다', () => {
    render(<Input label="이메일" error="형식이 맞지 않습니다" />);
    const input = screen.getByRole('textbox', { name: '이메일' });
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription('형식이 맞지 않습니다');
  });
  it('Select는 라벨로 찾고 값을 바꾼다', async () => {
    const onChange = vi.fn();
    render(
      <Select
        label="역할"
        options={[
          { value: 'view', label: '보기' },
          { value: 'edit', label: '편집' },
        ]}
        onChange={(e) => onChange(e.target.value)}
      />,
    );
    await userEvent.selectOptions(screen.getByRole('combobox', { name: '역할' }), 'edit');
    expect(onChange).toHaveBeenCalledWith('edit');
  });
});

describe('Checkbox · Switch', () => {
  function Both() {
    const [a, setA] = useState(false);
    const [b, setB] = useState(false);
    return (
      <>
        <Checkbox checked={a} onCheckedChange={setA} label="완료" />
        <Switch checked={b} onCheckedChange={setB} label="상위 권한 상속" />
      </>
    );
  }
  it('키보드(Space)로 켜고 끈다', async () => {
    render(<Both />);
    const cb = screen.getByRole('checkbox', { name: '완료' });
    cb.focus();
    await userEvent.keyboard(' ');
    expect(cb).toHaveAttribute('aria-checked', 'true');
    const sw = screen.getByRole('switch', { name: '상위 권한 상속' });
    sw.focus();
    await userEvent.keyboard(' ');
    expect(sw).toHaveAttribute('aria-checked', 'true');
  });
});

describe('Menu', () => {
  it('트리거로 열고 항목을 고르면 onSelect', async () => {
    const onSelect = vi.fn();
    render(
      <Menu
        label="페이지 메뉴"
        trigger={<button type="button">더보기</button>}
        items={[{ key: 'dup', label: '복제', onSelect, shortcut: 'Ctrl+D' }, 'separator']}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: '더보기' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: /복제/ }));
    expect(onSelect).toHaveBeenCalled();
  });
  it('하나만 고르는 묶음은 menuitemradio + aria-checked, 고르면 onValueChange', async () => {
    const onValueChange = vi.fn();
    render(
      <Menu
        label="여는 방식"
        trigger={<button type="button">방식</button>}
        items={[
          {
            radio: '행 여는 방식',
            value: 'side',
            onValueChange,
            options: [
              { value: 'side', label: '옆 패널로 열기' },
              { value: 'center', label: '가운데 창으로 열기' },
            ],
          },
        ]}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: '방식' }));
    expect(await screen.findByRole('group', { name: '행 여는 방식' })).toBeInTheDocument();
    expect(screen.getByRole('menuitemradio', { name: '옆 패널로 열기' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await userEvent.click(screen.getByRole('menuitemradio', { name: '가운데 창으로 열기' }));
    expect(onValueChange).toHaveBeenCalledWith('center');
  });
});

describe('Dialog', () => {
  it('제목이 대화상자 이름, Esc로 닫고 연 버튼으로 포커스가 돌아간다', async () => {
    function Host() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            공유
          </button>
          <Dialog open={open} onOpenChange={setOpen} title="공유" closeLabel="닫기">
            <input aria-label="검색" />
          </Dialog>
        </>
      );
    }
    render(<Host />);
    const opener = screen.getByRole('button', { name: '공유' });
    await userEvent.click(opener);
    expect(await screen.findByRole('dialog', { name: '공유' })).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(opener).toHaveFocus());
  });
});

describe('Dialog 첫 포커스 (M3 검토 H4)', () => {
  it('H4 첫 포커스는 닫기 X가 아니라 첫 입력, 닫기 X는 DOM 맨 뒤 · 본문이 없으면 본문 영역 없음', async () => {
    render(
      <Dialog
        open
        onOpenChange={() => {}}
        title="이름 바꾸기"
        closeLabel="닫기"
        footer={<button type="button">저장</button>}
      >
        <input aria-label="이름" />
      </Dialog>,
    );
    const dlg = await screen.findByRole('dialog', { name: '이름 바꾸기' });
    await waitFor(() => expect(screen.getByRole('textbox', { name: '이름' })).toHaveFocus());
    const buttons = within(dlg).getAllByRole('button');
    expect(buttons.at(-1)).toHaveAccessibleName('닫기');
  });
  it('H4 본문 없는 확인창은 첫 포커스가 바닥 버튼', async () => {
    render(
      <Dialog
        open
        onOpenChange={() => {}}
        title="지울까요?"
        closeLabel="닫기"
        footer={<button type="button">취소</button>}
      >
        {null}
      </Dialog>,
    );
    await waitFor(() => expect(screen.getByRole('button', { name: '취소' })).toHaveFocus());
  });
});

describe('Tabs', () => {
  it('방향키로 탭을 옮긴다', async () => {
    render(
      <Tabs defaultValue="a">
        <TabsList label="보기">
          <TabsTrigger value="a">표</TabsTrigger>
          <TabsTrigger value="b">보드</TabsTrigger>
        </TabsList>
        <TabsContent value="a">표 내용</TabsContent>
        <TabsContent value="b">보드 내용</TabsContent>
      </Tabs>,
    );
    screen.getByRole('tab', { name: '표' }).focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: '보드' })).toHaveAttribute('aria-selected', 'true');
  });
});

describe('Toast', () => {
  it('status 영역에 메시지를 띄우고 닫기 버튼으로 닫는다', async () => {
    function Trigger() {
      const toast = useToast();
      return (
        <button type="button" onClick={() => toast.show({ message: '이동하지 못했습니다' })}>
          실행
        </button>
      );
    }
    render(
      <ToastProvider closeLabel="닫기" regionLabel="알림">
        <Trigger />
      </ToastProvider>,
    );
    await userEvent.click(screen.getByRole('button', { name: '실행' }));
    expect(screen.getByRole('status')).toHaveTextContent('이동하지 못했습니다');
    await userEvent.click(screen.getByRole('button', { name: '닫기' }));
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });
});

describe('Avatar', () => {
  it('한글 이름은 이름 두 글자, 색은 사용자 ID로 고정(1~8)', () => {
    expect(initials('김세아')).toBe('세아');
    expect(initials('Kim')).toBe('K');
    const i = collabColorIndex('user-1');
    expect(i).toBeGreaterThanOrEqual(1);
    expect(i).toBeLessThanOrEqual(8);
    expect(collabColorIndex('user-1')).toBe(i);
    render(<Avatar userId="u" name="김세아" labelled />);
    expect(screen.getByRole('img', { name: '김세아' })).toBeInTheDocument();
  });
});

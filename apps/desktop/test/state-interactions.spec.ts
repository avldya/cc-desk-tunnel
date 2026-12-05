import { test, expect } from '@playwright/test';

test('a reload finishing after a newer edit keeps the text and its original base version', async ({
  page,
}) => {
  await page.goto('/');
  await page.evaluate(async () => {
    const rp = '/node_modules/.vite/deps/react.js',
      dp = '/node_modules/.vite/deps/react-dom_client.js';
    const cp = '/src/GlobalInstructions.tsx';
    const React = (await import(rp)).default,
      { createRoot } = (await import(dp)).default;
    const Editor = (await import(cp)).default;
    let reads = 0;
    const client = {
      fetch: async (cmd: { type: string; text?: string; version?: string }) => {
        if (cmd.type === 'instructions.get') {
          if (reads++ === 0) return { text: 'base', version: '1' };
          return await new Promise((resolve) =>
            Object.assign(window, {
              finishEditorRead: () => resolve({ text: 'remote', version: '2' }),
            }),
          );
        }
        document.body.dataset.writeVersion = cmd.version;
        throw new Error('version conflict');
      },
    };
    const root = document.createElement('div');
    document.body.replaceChildren(root);
    createRoot(root).render(React.createElement(Editor, { client }));
  });
  const box = page.getByRole('textbox');
  await expect(box).toHaveValue('base');
  await page.getByRole('button', { name: /重新读取|重新加载|重新载入|重读/ }).click();
  await box.fill('local');
  await page.evaluate(() =>
    (window as unknown as { finishEditorRead: () => void }).finishEditorRead(),
  );
  await expect(box).toHaveValue('local');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.locator('body')).toHaveAttribute('data-write-version', '1');
  await expect(page.getByRole('alert')).toContainText('version conflict');
  await expect(box).toHaveValue('local');
});

test('the same file path on a different device keeps the new preview when an old read completes', async ({
  page,
}) => {
  await page.goto('/');
  await page.evaluate(async () => {
    const rp = '/node_modules/.vite/deps/react.js',
      dp = '/node_modules/.vite/deps/react-dom_client.js',
      cp = '/src/FilePanel.tsx';
    const React = (await import(rp)).default,
      { createRoot } = (await import(dp)).default,
      { default: Panel } = await import(cp);
    const places = [
      { id: 'local', kind: 'local', label: 'Here', style: 'posix' },
      { id: 'device', kind: 'device', label: 'There', style: 'posix' },
    ];
    const result = (text: string) => ({
      bytes: new TextEncoder().encode(text),
      size: text.length,
      truncated: false,
    });
    Object.assign(window, {
      desktop: {
        files: {
          onProgress: () => () => {},
          list: async () => [{ name: 'sample.txt', kind: 'file', size: 8, mtime: 0 }],
          home: async () => '/tmp',
          stat: async () => ({ kind: 'file' }),
          changes: async () => [],
          read: async (id: string) => {
            if (id === 'device') return result('current preview');
            document.body.dataset.localRead = 'yes';
            return await new Promise((resolve) =>
              Object.assign(window, { finishOldRead: () => resolve(result('stale preview')) }),
            );
          },
        },
      },
    });
    const host = document.createElement('div');
    document.body.replaceChildren(host);
    const root = createRoot(host);
    const render = (id: string, at: number) =>
      root.render(
        React.createElement(Panel, {
          places,
          start: () => '/tmp',
          sessionKey: 's',
          info: null,
          layout: 'page',
          setPage: () => {},
          close: () => {},
          noticeKey: 'test',
          project: null,
          request: { place: id, path: '/tmp/sample.txt', at },
          aliasOf: () => undefined,
        }),
      );
    Object.assign(window, { switchFileDevice: () => render('device', 2) });
    render('local', 1);
  });
  await expect(page.locator('body')).toHaveAttribute('data-local-read', 'yes');
  await page.evaluate(() =>
    (window as unknown as { switchFileDevice: () => void }).switchFileDevice(),
  );
  await expect(page.locator('.file-code')).toContainText('current preview');
  await page.evaluate(async () => {
    (window as unknown as { finishOldRead: () => void }).finishOldRead();
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
  await expect(page.locator('.file-code')).toContainText('current preview');
});

test('a clear before draft hydration and an edit during send both survive old completions', async ({
  page,
}) => {
  await page.goto('/');
  await page.evaluate(async () => {
    const rp = '/node_modules/.vite/deps/react.js',
      dp = '/node_modules/.vite/deps/react-dom_client.js',
      hp = '/src/drafts.ts';
    const React = (await import(rp)).default,
      { createRoot } = (await import(dp)).default,
      { useDrafts } = await import(hp);
    let finish!: (v: Record<string, string>) => void;
    let ack!: () => void;
    Object.assign(window, {
      desktop: {
        loadDrafts: () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
        saveDrafts: async (value: Record<string, string>) => {
          document.body.dataset.drafts = JSON.stringify(value);
        },
      },
    });
    function Editor() {
      const [drafts, edit, clearOnSuccess] = useDrafts();
      const button = (label: string, onClick: () => void) =>
        React.createElement('button', { onClick }, label);
      return React.createElement(
        'main',
        null,
        React.createElement('output', null, JSON.stringify(drafts)),
        button('Clear', () => edit('a', '')),
        button('Read', () => finish({ a: 'old', b: 'other' })),
        button('Type', () => edit('a', 'next')),
        button('Send', () => {
          ack = clearOnSuccess('a');
        }),
        button('Edit again', () => edit('a', 'new')),
        button('Acknowledge', () => ack()),
      );
    }
    const root = document.createElement('div');
    document.body.replaceChildren(root);
    createRoot(root).render(React.createElement(Editor));
  });
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click();
  await click('Clear');
  await click('Read');
  await expect(page.locator('output')).toHaveText('{"b":"other"}');
  await click('Type');
  await click('Send');
  await click('Edit again');
  await click('Acknowledge');
  await expect(page.locator('output')).toContainText('"a":"new"');
  await expect(page.locator('body')).toHaveAttribute('data-drafts', /"a":"new"/);
});

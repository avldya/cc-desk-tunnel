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

async function mountFilePanel(page: import('@playwright/test').Page) {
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
    const render = (id: string, at: number, path = '/tmp/sample.txt') =>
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
          request: { place: id, path, at },
          aliasOf: () => undefined,
        }),
      );
    Object.assign(window, {
      switchFileDevice: () => render('device', 2),
      followSlowLink: () => {
        window.desktop!.files.stat = async () =>
          new Promise((resolve) =>
            Object.assign(window, {
              finishStat: () => resolve({ kind: 'file', size: 8, mtime: 0 }),
            }),
          );
        window.desktop!.files.read = async (_place, path) => result(path);
        render('local', 3, '/tmp/earlier.txt');
      },
    });
    render('local', 1);
  });
  await expect(page.locator('body')).toHaveAttribute('data-local-read', 'yes');
}

test('the same file path on a different device keeps the new preview when an old read completes', async ({
  page,
}) => {
  await mountFilePanel(page);
  await page.evaluate(() =>
    (window as unknown as { switchFileDevice: () => void }).switchFileDevice(),
  );
  await expect(page.locator('.file-places [aria-selected="true"]')).toHaveText('There');
  const preview = page.locator('.file-preview .file-code .cm-content');
  await expect(preview).toContainText('current preview');
  await page.evaluate(async () => {
    (window as unknown as { finishOldRead: () => void }).finishOldRead();
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
  await expect(preview).toContainText('current preview');
  await expect(preview).not.toContainText('stale preview');
});

test('a file chosen in the list supersedes a link still waiting for its path', async ({ page }) => {
  await mountFilePanel(page);
  await page.evaluate(() => (window as unknown as { followSlowLink: () => void }).followSlowLink());
  await page.waitForFunction(() => 'finishStat' in window);
  await page.locator('.file-list tbody').getByText('sample.txt').click();
  const preview = page.locator('.file-preview .file-code .cm-content');
  await expect(preview).toContainText('/tmp/sample.txt');
  await page.evaluate(async () => {
    (window as unknown as { finishStat: () => void }).finishStat();
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
  await expect(preview).toContainText('/tmp/sample.txt');
  await expect(page.locator('.file-tab')).toHaveCount(1);
});

test('a missing link on another computer still opens its folder and reports the error', async ({
  page,
}) => {
  await mountFilePanel(page);
  await page.evaluate(() => {
    window.desktop!.files.stat = async () => {
      throw new Error('File vanished');
    };
    window.desktop!.files.list = async (id) => [
      { name: id + '.txt', kind: 'file', size: 8, mtime: 0 },
    ];
    (window as unknown as { switchFileDevice: () => void }).switchFileDevice();
  });
  await expect(page.locator('.file-places [aria-selected="true"]')).toHaveText('There');
  await expect(page.locator('.file-list tbody')).toContainText('device.txt');
  await expect(page.locator('.file-panel')).toContainText('File vanished');
});

test('a pending typed path cannot replace newer edits and the accepted listing is read once', async ({
  page,
}) => {
  await mountFilePanel(page);
  await page.evaluate(() => {
    let reads = 0;
    window.desktop!.files.stat = async () => ({ kind: 'directory', size: 0, mtime: 0 });
    window.desktop!.files.list = async (_id, path) => {
      if (path === '/old')
        return new Promise((resolve) =>
          Object.assign(window, { finishOldPath: () => resolve([]) }),
        );
      document.body.dataset.listReads = String(++reads);
      return [{ name: 'current.txt', kind: 'file', size: 8, mtime: 0 }];
    };
  });
  await page.locator('.file-path-open').click();
  const box = page.locator('.file-path-input');
  await box.fill('/old');
  await box.press('Enter');
  await page.waitForFunction(() => 'finishOldPath' in window);
  await box.fill('/new');
  await page.evaluate(async () => {
    (window as unknown as { finishOldPath: () => void }).finishOldPath();
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
  await expect(box).toHaveValue('/new');
  await box.press('Enter');
  await expect(page.locator('.file-crumb-list .current')).toHaveText('new');
  await expect(page.locator('.file-list tbody')).toContainText('current.txt');
  await expect(page.locator('body')).toHaveAttribute('data-list-reads', '1');
});

test('an older directory refresh cannot replace a newer listing in the same place', async ({
  page,
}) => {
  await mountFilePanel(page);
  const list = page.locator('.file-list tbody');
  await expect(list).toContainText('sample.txt');
  await page.evaluate(() => {
    let first = true;
    window.desktop!.files.list = async () => {
      const entry = { name: 'new.txt', kind: 'file' as const, size: 8, mtime: 0 };
      if (!first) return [entry];
      first = false;
      return new Promise((resolve) =>
        Object.assign(window, {
          finishOldList: () => resolve([{ ...entry, name: 'old.txt' }]),
        }),
      );
    };
  });
  const refresh = page.locator('.file-panel-head').getByRole('button', { name: '刷新' });
  await refresh.click();
  await refresh.click();
  await expect(list).toContainText('new.txt');
  await page.evaluate(async () => {
    (window as unknown as { finishOldList: () => void }).finishOldList();
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
  await expect(list).toContainText('new.txt');
  await expect(list).not.toContainText('old.txt');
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
        button('Read', () => finish({ a: 'old', b: 'other', c: 'saved', d: 'early', e: 'late' })),
        button('Append before read', () => {
          const append = (current: string) => current + ' reference';
          edit('c', append);
          edit('c', (current: string) => current + ' withdrawn');
          edit('d', append);
          clearOnSuccess('d')();
          edit('e', append);
          ack = clearOnSuccess('e');
        }),
        button('Type', () => edit('a', 'next')),
        button('Send', () => {
          ack = clearOnSuccess('a');
        }),
        button('Edit again', () => edit('a', 'new')),
        button('Withdraw twice', () => {
          edit('a', (current: string) => current + ' first');
          edit('a', (current: string) => current + ' second');
        }),
        button('Acknowledge', () => ack()),
      );
    }
    const root = document.createElement('div');
    document.body.replaceChildren(root);
    createRoot(root).render(React.createElement(Editor));
  });
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click();
  await click('Clear');
  await click('Append before read');
  await click('Read');
  await expect(page.locator('output')).toHaveText(
    '{"b":"other","c":"saved reference withdrawn","d":"early","e":"late reference"}',
  );
  await click('Acknowledge');
  await expect(page.locator('output')).toHaveText(
    '{"b":"other","c":"saved reference withdrawn","d":"early","e":"late"}',
  );
  await click('Type');
  await click('Send');
  await click('Edit again');
  await click('Acknowledge');
  await expect(page.locator('output')).toContainText('"a":"new"');
  await expect(page.locator('body')).toHaveAttribute('data-drafts', /"a":"new"/);
  await click('Send');
  await click('Withdraw twice');
  await click('Acknowledge');
  await expect(page.locator('output')).toContainText('"a":"new first second"');
  await expect(page.locator('body')).toHaveAttribute('data-drafts', /"a":"new first second"/);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { droppedProjectOrder, pathKey } from '../src/paths.ts';

test('a project drop uses the latest rows and ignores removed projects and changed pin groups', () => {
  const paths = ['D:\\One', 'D:\\Two', 'D:\\Three'];
  const groups = paths.map((path) => ({ key: pathKey(path), project: { path } }));
  const [first, second, third] = groups.map((group) => group.key);
  assert.deepEqual(droppedProjectOrder(groups, third, first, false, []), [
    paths[2],
    paths[0],
    paths[1],
  ]);
  assert.deepEqual(droppedProjectOrder(groups, first, second, true, []), [
    paths[1],
    paths[0],
    paths[2],
  ]);
  assert.equal(droppedProjectOrder(groups.slice(1), first, third, true, []), undefined);
  assert.equal(droppedProjectOrder(groups.slice(1), third, first, false, []), undefined);
  assert.equal(droppedProjectOrder(groups, first, third, true, [first]), undefined);
});

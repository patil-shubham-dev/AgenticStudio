// A directory symlink for containment tests. Windows without Developer Mode or admin rights refuses
// symlink creation with EPERM, but a junction is an unprivileged reparse point and realpath resolves it
// to the same target, so tests still exercise the boundary rather than skipping the assertion.
import fs from 'node:fs'
import path from 'node:path'

export function directoryLink(target, link) {
  try {
    fs.symlinkSync(target, link, 'dir')
  } catch (error) {
    if (process.platform !== 'win32' || error.code !== 'EPERM') throw error
    // Junctions require an absolute target. A relative target is relative to the link's folder, as with symlinks.
    fs.symlinkSync(path.resolve(path.dirname(link), target), link, 'junction')
  }
}

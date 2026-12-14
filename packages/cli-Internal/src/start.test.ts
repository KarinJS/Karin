import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { start } from './start'

vi.mock('node:child_process', () => ({ execSync: vi.fn() }))

describe('start', () => {
  let dir: string
  let packageDir: string
  let originalCwd: string
  let originalEnv: NodeJS.ProcessEnv

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'karin-workspace-start-'))
    packageDir = path.join(dir, 'packages', 'bot')
    fs.mkdirSync(packageDir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'pnpm-workspace.yaml'), 'packages:\n  - packages/*\nallowBuilds: {}\n')
    fs.writeFileSync(path.join(packageDir, 'package.json'), '{"name":"bot"}')
    originalCwd = process.cwd()
    originalEnv = { ...process.env }
    process.chdir(packageDir)
    delete process.env.npm_package_json
    vi.mocked(execSync).mockReset()
    vi.mocked(execSync).mockImplementation((command => {
      if (String(command).startsWith('pnpm --recursive list')) return Buffer.from(packageDir)
      throw new Error(`Unexpected command: ${String(command)}`)
    }) as typeof execSync)
  })

  afterEach(() => {
    process.chdir(originalCwd)
    process.env = originalEnv
    fs.rmSync(dir, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  it.each([true, false])('starts a workspace package without repeating initialization (Karin root configuration: %s)', async (karinRoot) => {
    if (!karinRoot) {
      fs.writeFileSync(path.join(dir, 'pnpm-workspace.yaml'), 'packages:\n  - packages/*\n')
    }
    const marker = path.join(dir, 'started')
    fs.writeFileSync(
      path.join(packageDir, 'index.mjs'),
      `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(marker)}, 'started')`
    )

    await start()
    await start()

    expect(fs.readFileSync(marker, 'utf-8')).toBe('started')
    expect(execSync).toHaveBeenCalledTimes(2)
    expect(execSync).not.toHaveBeenCalledWith('npx karin init', expect.anything())
  })
})

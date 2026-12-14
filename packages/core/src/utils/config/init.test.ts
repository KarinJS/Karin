import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initConfig } from './init'

vi.mock('node:child_process', () => ({ execSync: vi.fn() }))
vi.mock('@/env', () => ({ setVersion: vi.fn(), setRuntime: vi.fn() }))
vi.mock('@/utils/config/pkg', () => ({ pkg: vi.fn(() => ({ version: '1.18.0' })) }))
vi.mock('./file', () => ({ initConfigCache: vi.fn() }))

describe('initConfig', () => {
  let dir: string
  let originalCwd: string
  let originalEnv: NodeJS.ProcessEnv
  let originalLogger: typeof global.logger

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'karin-config-init-'))
    originalCwd = process.cwd()
    originalEnv = { ...process.env }
    originalLogger = global.logger
    process.chdir(dir)
    process.env.EBV_FILE = '.env'
    Reflect.deleteProperty(process.env, 'HTTP_PORT')
    Reflect.deleteProperty(process.env, 'HTTP_HOST')
    process.env.NODE_ENV = 'development'
    global.logger = {
      error: vi.fn(),
      info: vi.fn(),
      yellow: (value: string) => value,
      green: (value: string) => value,
    } as unknown as typeof global.logger
    vi.mocked(execSync).mockReset()
  })

  afterEach(() => {
    process.chdir(originalCwd)
    process.env = originalEnv
    global.logger = originalLogger
    fs.rmSync(dir, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  it('loads the environment values written by automatic initialization', async () => {
    vi.mocked(execSync).mockImplementation(() => {
      fs.writeFileSync(path.join(dir, '.env'), 'HTTP_PORT=7777\nHTTP_HOST=0.0.0.0\nNODE_ENV=production\n')
      return Buffer.from('')
    })

    await initConfig({
      basePath: path.join(dir, '@karinjs'),
      configPath: path.join(dir, '@karinjs', 'config'),
      dataPath: path.join(dir, '@karinjs', 'data'),
      tempPath: path.join(dir, '@karinjs', 'temp'),
      htmlPath: path.join(dir, '@karinjs', 'temp', 'html'),
      consolePath: path.join(dir, '@karinjs', 'temp', 'console'),
      resourcePath: path.join(dir, '@karinjs', 'resource'),
      sandboxDataPath: path.join(dir, '@karinjs', 'data', 'sandbox'),
      sandboxTempPath: path.join(dir, '@karinjs', 'temp', 'sandbox'),
    } as Parameters<typeof initConfig>[0])

    expect(process.env.HTTP_PORT).toBe('7777')
    expect(process.env.HTTP_HOST).toBe('0.0.0.0')
    expect(process.env.NODE_ENV).toBe('development')
    expect(new URL('/api/v1', `http://127.0.0.1:${process.env.HTTP_PORT}`).toString()).toBe('http://127.0.0.1:7777/api/v1')
  })
})

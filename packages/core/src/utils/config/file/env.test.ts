import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearRequireFile, requireFileSync } from '../../fs/require'
import initEnv, { getEnv } from './env'

const { watchMock, emit, updateJwt, disconnect } = vi.hoisted(() => ({
  watchMock: vi.fn(),
  emit: vi.fn(),
  updateJwt: vi.fn(),
  disconnect: vi.fn(),
}))

vi.mock('../../fs/watch', () => ({ watch: watchMock }))
vi.mock('@/utils/fs', () => ({ FILE_CHANGE: 'file:change' }))
vi.mock('@/core/internal/listeners', () => ({ listeners: { emit } }))
vi.mock('@/server/auth/jwt', () => ({ updateJwt }))
vi.mock('@/adapter/onebot/create/create', () => ({ disconnectAllOneBotServer: disconnect }))

describe('environment reload', () => {
  let dir: string
  let file: string
  let originalCwd: string
  let originalEnv: NodeJS.ProcessEnv
  let originalLogger: typeof global.logger

  beforeEach(() => {
    originalCwd = process.cwd()
    originalEnv = { ...process.env }
    originalLogger = global.logger
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'karin-env-reload-'))
    file = path.join(dir, '.env')
    process.chdir(dir)
    process.env.EBV_FILE = '.env'
    process.env.HTTP_AUTH_KEY = 'old-key'
    global.logger = { warn: vi.fn(), error: vi.fn(), level: 'info' } as unknown as typeof global.logger
    vi.clearAllMocks()
  })

  afterEach(() => {
    clearRequireFile(file)
    process.chdir(originalCwd)
    process.env = originalEnv
    global.logger = originalLogger
    fs.rmSync(dir, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  it('keeps the cached environment when RUNTIME is missing and accepts a complete replacement', () => {
    fs.writeFileSync(file, 'HTTP_AUTH_KEY=old-key\nWS_SERVER_AUTH_KEY=ws-key\nRUNTIME=node\n')
    initEnv()
    const oldData = getEnv(file)
    const [, callback, options] = watchMock.mock.calls[0]

    fs.writeFileSync(file, 'HTTP_AUTH_KEY=new-key\n')
    expect(() => requireFileSync(file, { ...options, force: true })).toThrow('RUNTIME')
    expect(getEnv(file)).toEqual(oldData)
    expect(process.env.HTTP_AUTH_KEY).toBe('old-key')
    expect(updateJwt).not.toHaveBeenCalled()

    fs.writeFileSync(file, 'HTTP_AUTH_KEY=new-key\nWS_SERVER_AUTH_KEY=ws-key\nRUNTIME=node\n')
    const newData = requireFileSync(file, { ...options, force: true })
    callback(oldData, newData)

    expect(process.env.HTTP_AUTH_KEY).toBe('new-key')
    expect(getEnv(file)).toEqual(newData)
    expect(updateJwt).toHaveBeenCalledOnce()
    expect(disconnect).not.toHaveBeenCalled()
    expect(emit).toHaveBeenCalledWith('file:change:.env', expect.objectContaining({ old: oldData, data: newData }))
  })
})

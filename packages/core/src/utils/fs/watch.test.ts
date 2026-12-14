import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearRequireFile, requireFileSync } from './require'
import { watch } from './watch'

const { watchMock } = vi.hoisted(() => ({ watchMock: vi.fn() }))

vi.mock('chokidar', () => ({
  default: { watch: watchMock },
}))

class FakeWatcher extends EventEmitter {
  close = vi.fn(() => {
    this.emit('close')
    return Promise.resolve(this)
  })
}

describe('watch', () => {
  type ChangeCallback = (oldData: unknown, newData: unknown) => void

  let dir: string
  let file: string
  let watcher: FakeWatcher
  let originalLogger: typeof global.logger
  let onChange: ReturnType<typeof vi.fn<ChangeCallback>>
  let stopWatching: (() => Promise<unknown>) | undefined

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'karin-watch-'))
    file = path.join(dir, 'config.json')
    watcher = new FakeWatcher()
    watchMock.mockReset().mockReturnValue(watcher)
    originalLogger = global.logger
    global.logger = {
      error: vi.fn(),
      info: vi.fn(),
      yellow: (value: string) => value,
      green: (value: string) => value,
    } as unknown as typeof global.logger
    onChange = vi.fn<ChangeCallback>()
    stopWatching = undefined
  })

  afterEach(async () => {
    if (stopWatching) await stopWatching()
    clearRequireFile(file)
    vi.useRealTimers()
    global.logger = originalLogger
    fs.rmSync(dir, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  it('keeps a valid JSON cache during a partial write and calls back once after recovery', async () => {
    vi.useFakeTimers()
    fs.writeFileSync(file, '{"value":"old"}')
    const oldValue = requireFileSync<{ value: string }>(file, { type: 'json', ex: 0 })
    const handle = watch(file, (oldData, newData) => onChange(oldData, newData), {
      type: 'json',
      ex: 0,
      force: true,
    })
    stopWatching = () => handle.close()

    fs.writeFileSync(file, '{"value":')
    handle.watcher.emit('change', file)

    expect(requireFileSync(file, { readCache: true })).toEqual(oldValue)
    expect(onChange).not.toHaveBeenCalled()

    // The initial read failed; after the first 25 ms retry also sees partial data.
    await vi.advanceTimersByTimeAsync(25)
    expect(requireFileSync(file, { readCache: true })).toEqual(oldValue)
    expect(onChange).not.toHaveBeenCalled()

    fs.writeFileSync(file, '{"value":"new"}')
    handle.watcher.emit('change', file)
    handle.watcher.emit('change', file)
    await vi.advanceTimersByTimeAsync(50)

    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith(oldValue, { value: 'new' })
    expect(requireFileSync(file, { readCache: true })).toEqual({ value: 'new' })
  })

  it('keeps the original old value when the cache is read during retry backoff', async () => {
    vi.useFakeTimers()
    fs.writeFileSync(file, '{"value":"old"}')
    const oldValue = requireFileSync<{ value: string }>(file, { type: 'json', ex: 0 })
    const handle = watch(file, (oldData, newData) => onChange(oldData, newData), {
      type: 'json',
      ex: 0,
      force: true,
    })
    stopWatching = () => handle.close()

    fs.writeFileSync(file, '{"value":')
    handle.watcher.emit('change', file)
    await vi.advanceTimersByTimeAsync(1)

    fs.writeFileSync(file, '{"value":"new"}')
    expect(handle.value).toEqual({ value: 'new' })
    await vi.advanceTimersByTimeAsync(25)

    expect(onChange).toHaveBeenCalledOnce()
    expect(onChange).toHaveBeenCalledWith(oldValue, { value: 'new' })
  })

  it('keeps the old cache when a change cannot read the file and reloads after it returns', async () => {
    vi.useFakeTimers()
    fs.writeFileSync(file, '{"value":"old"}')
    const oldValue = requireFileSync<{ value: string }>(file, { type: 'json', ex: 0 })
    const handle = watch(file, (oldData, newData) => onChange(oldData, newData), {
      type: 'json',
      ex: 0,
    })
    stopWatching = () => handle.close()

    fs.rmSync(file)
    handle.watcher.emit('change', file)

    expect(requireFileSync(file, { readCache: true })).toEqual(oldValue)
    expect(onChange).not.toHaveBeenCalled()

    fs.writeFileSync(file, '{"value":"restored"}')
    handle.watcher.emit('change', file)
    await vi.advanceTimersByTimeAsync(25)

    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith(oldValue, { value: 'restored' })
    expect(requireFileSync(file, { readCache: true })).toEqual({ value: 'restored' })
  })

  it('preserves the cache on custom parser errors, exhausts retries, and recovers on a later change', async () => {
    vi.useFakeTimers()
    fs.writeFileSync(file, 'old')
    const parser = vi.fn((content: string) => {
      if (content === 'partial') throw new Error('incomplete config')
      return { value: content }
    })
    const options = { parser, ex: 0 }
    const oldValue = requireFileSync(file, options)
    parser.mockClear()
    const handle = watch(file, (oldData, newData) => onChange(oldData, newData), options)
    stopWatching = () => handle.close()

    fs.writeFileSync(file, 'partial')
    handle.watcher.emit('change', file)

    expect(requireFileSync(file, { readCache: true })).toEqual(oldValue)
    expect(onChange).not.toHaveBeenCalled()

    // One initial attempt plus three bounded retries (25, 50, and 100 ms).
    await vi.advanceTimersByTimeAsync(175)
    expect(parser).toHaveBeenCalledTimes(4)
    expect(requireFileSync(file, { readCache: true })).toEqual(oldValue)
    expect(onChange).not.toHaveBeenCalled()
    expect(global.logger.error).toHaveBeenCalledTimes(1)

    fs.writeFileSync(file, 'recovered')
    handle.watcher.emit('change', file)

    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith(oldValue, { value: 'recovered' })
    expect(requireFileSync(file, { readCache: true })).toEqual({ value: 'recovered' })
  })

  it('contains rejected asynchronous change callbacks', async () => {
    fs.writeFileSync(file, '{"value":"old"}')
    requireFileSync(file, { type: 'json', ex: 0 })
    const handle = watch(file, async () => {
      throw new Error('callback failed')
    }, { type: 'json', ex: 0 })
    stopWatching = () => handle.close()

    fs.writeFileSync(file, '{"value":"new"}')
    handle.watcher.emit('change', file)

    await vi.waitFor(() => expect(global.logger.error).toHaveBeenCalledWith(
      expect.stringContaining('[watch][callback-error]'),
      expect.any(Error)
    ))
    expect(requireFileSync(file, { readCache: true })).toEqual({ value: 'new' })
  })

  it('cancels a pending reload when closed without depending on a close event', async () => {
    vi.useFakeTimers()
    fs.writeFileSync(file, '{"value":"old"}')
    requireFileSync(file, { type: 'json', ex: 0 })
    const handle = watch(file, onChange, { type: 'json', ex: 0 })
    watcher.close.mockImplementation(() => Promise.resolve(watcher))
    stopWatching = () => handle.close()
    fs.writeFileSync(file, '{"value":')
    handle.watcher.emit('change', file)

    await handle.close()
    fs.writeFileSync(file, '{"value":"new"}')
    await vi.advanceTimersByTimeAsync(175)

    expect(onChange).not.toHaveBeenCalled()
    expect(requireFileSync(file, { readCache: true })).toBeUndefined()
  })
})

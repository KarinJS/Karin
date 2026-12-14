import path from 'node:path'
import chokidar, { type FSWatcher } from 'chokidar'
import { clearRequireFile, requireFileSync } from './require'

const RETRY_DELAYS = [25, 50, 100] as const

interface WatchState {
  watcher: FSWatcher
  active: boolean
  revision: number
  processing: boolean
}

const cache = new Map<string, WatchState>()

const logError = (message: string, error: unknown) => {
  try {
    logger.error(message, error)
  } catch {
    // Logging must not turn a handled watcher error into an unhandled rejection.
  }
}

const retryDelay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

const closeWatcher = (file: string, watcher: FSWatcher) => {
  const state = cache.get(file)
  if (state?.watcher === watcher) {
    state.active = false
    cache.delete(file)
    clearRequireFile(file)
  }
  return watcher.close()
}

/** Reload one file at a time. Multiple changes during a retry are coalesced. */
const reload = <T>(
  file: string,
  fnc: (oldData: T, newData: T) => void,
  options: Parameters<typeof requireFileSync>[1],
  state: WatchState
) => {
  if (!state.active || state.processing) return
  state.processing = true

  let completedRevision = state.revision

  const runReload = async () => {
    let retries = 0

    try {
      while (state.active) {
        const revision = state.revision
        let oldData: T
        let newData: T

        try {
          oldData = requireFileSync<T>(file, { ...options, force: false, readCache: true })
          // Parsing happens before requireFileSync updates its cache. If it throws,
          // the previously cached value remains available for the next attempt.
          newData = requireFileSync<T>(file, { ...options, force: true })
        } catch (error) {
          if (!state.active || cache.get(file) !== state) {
            completedRevision = state.revision
            return
          }

          if (retries >= RETRY_DELAYS.length) {
            completedRevision = state.revision
            logError(
              `[watch][error] Failed to reload ${path.relative(process.cwd(), file).replace(/\\/g, '/')}`,
              error
            )
            return
          }

          await retryDelay(RETRY_DELAYS[retries]!)
          retries++
          continue
        }

        if (!state.active || cache.get(file) !== state) {
          completedRevision = state.revision
          return
        }

        completedRevision = revision
        if (typeof fnc === 'function') {
          try {
            await fnc(oldData, newData)
          } catch (error) {
            logError(
              `[watch][callback-error] ${path.relative(process.cwd(), file).replace(/\\/g, '/')}`,
              error
            )
          }
        }
        return
      }

      completedRevision = state.revision
    } catch (error) {
      // Keep unexpected errors contained as well; event emitters do not await
      // async listeners, so an escaping rejection would otherwise be unhandled.
      completedRevision = state.revision
      logError(
        `[watch][error] Failed to reload ${path.relative(process.cwd(), file).replace(/\\/g, '/')}`,
        error
      )
    } finally {
      state.processing = false

      // A synchronous parser/callback can itself trigger another change event.
      // Start a fresh serialized pass for that event after this one has settled.
      if (state.active && cache.get(file) === state && state.revision !== completedRevision) {
        reload(file, fnc, options, state)
      }
    }
  }

  runReload().catch(error => {
    logError(
      `[watch][error] Failed to reload ${path.relative(process.cwd(), file).replace(/\\/g, '/')}`,
      error
    )
  })
}

/**
 * 监听文件变动
 * @param file 文件路径
 * @param fnc 文件变动后调用的函数
 */
export const watch = <T>(
  file: string,
  fnc: (
    /** 旧数据 */
    oldData: T,
    /** 新数据 */
    newData: T,
  ) => void,
  options?: Parameters<typeof requireFileSync>[1]
) => {
  /** 检查此文件是否已有监听器 已有则先将原来的停止 */
  const previous = cache.get(file)
  if (previous) {
    previous.active = false
    cache.delete(file)
    previous.watcher.close()
  }

  /** 新的监听 */
  const watcher = chokidar.watch(file)
  const state: WatchState = { watcher, active: true, revision: 0, processing: false }
  /** 缓存监听器 */
  cache.set(file, state)
  /** 监听文件变动 */
  watcher.on('change', () => {
    if (!state.active || cache.get(file) !== state) return
    logger.info(`[watch][change] ${path.relative(process.cwd(), file).replace(/\\/g, '/')}`)
    state.revision++
    reload(file, fnc, options, state)
  })

  /** 监听删除 */
  watcher.on('unlink', () => {
    if (!state.active || cache.get(file) !== state) return
    logger.info(`[watch][unlink] ${path.relative(process.cwd(), file).replace(/\\/g, '/')}`)
    state.revision++
    clearRequireFile(file)
  })

  // @ts-ignore TODO: 严格意义来说可能不需要这个...
  watcher.once('close', () => {
    state.active = false
    if (cache.get(file) === state) {
      cache.delete(file)
      clearRequireFile(file)
    }
  })

  return new Watch<T>(file, watcher, options)
}

/**
 * 传入两个配置文件路径，监听第一个的变动并返回合并后的配置
 * @param dynamicFile 动态配置文件路径
 * @param defaultCFile 默认配置文件路径
 */
export const watchAndMerge = <T>(
  dynamicFile: string,
  defaultCFile: string,
  fnc: (oldData: T, newData: T) => T
) => {
  /** 监听器 */
  const watcher = watch(dynamicFile, fnc)
  return new Watcher<T>(dynamicFile, defaultCFile, watcher.watcher, watcher.options)
}

/**
 * 监听管理器
 * @param file 文件路径
 * @param fnc 文件变动后调用的函数
 */
export class Watch<T> {
  watcher: FSWatcher
  file: string
  options?: Parameters<typeof requireFileSync>[1]
  constructor (file: string, watcher: FSWatcher, options?: Parameters<typeof requireFileSync>[1]) {
    /** 监听器 */
    this.watcher = watcher
    /** 动态配置文件路径 */
    this.file = file
    /** 选项 */
    this.options = options
  }

  /**
   * @description 获取配置数据
   */
  get value () {
    return requireFileSync<T>(this.file, this.options)
  }

  /**
   * @description 关闭监听器并清理全部缓存
   */
  close () {
    return closeWatcher(this.file, this.watcher)
  }
}

/**
 * 监听管理器
 * @param dynamicFile 动态配置文件路径
 * @param defaultCFile 默认配置文件路径
 */
export class Watcher<T> {
  watcher: FSWatcher
  dynamicFile: string
  defaultCFile: string
  options?: Parameters<typeof requireFileSync>[1]
  constructor (
    dynamicFile: string,
    defaultCfgFile: string,
    watcher: FSWatcher,
    options?: Parameters<typeof requireFileSync>[1]
  ) {
    /** 监听器 */
    this.watcher = watcher
    /** 动态配置文件路径 */
    this.dynamicFile = dynamicFile
    /** 默认配置文件路径 */
    this.defaultCFile = defaultCfgFile
    /** 选项 */
    this.options = options
  }

  /**
   * @description 获取配置数据
   */
  get value () {
    const dynamicData = requireFileSync<T>(this.dynamicFile, this.options)
    const defaultData = requireFileSync<T>(this.defaultCFile, this.options)
    if (typeof defaultData === 'object' && typeof dynamicData === 'object') {
      return { ...defaultData, ...dynamicData }
    }

    if (Array.isArray(defaultData) && Array.isArray(dynamicData)) {
      return [...defaultData, ...dynamicData]
    }

    return dynamicData
  }

  /**
   * @description 关闭监听器并清理全部缓存
   */
  close () {
    /** 清理缓存 */
    if (cache.get(this.dynamicFile)?.watcher === this.watcher) clearRequireFile(this.defaultCFile)
    /** 关闭监听器 */
    return closeWatcher(this.dynamicFile, this.watcher)
  }
}

/**
 * 初始化项目说明
 * 1. @karinjs 目录
 * 2. 创建.npmrc
 * 3. 创建.pnpmfile.cjs
 * 4. 创建pnpm-workspace.yaml
 * 5. 标准化package.json
 * 6. 非开发环境创建plugins/karin-plugin-example
 * 7. 创建基本配置文件
 */

import fs from 'node:fs'
import path from 'node:path'
import { URL, fileURLToPath } from 'node:url'
import { execSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { MAIN } from './main'
import { getPnpmEngineStrict, getPnpmVersion } from './pnpm'
import { applyKarinWorkspace, updateYamlFile } from './workspace'
import type { WorkspaceData } from './workspace'

/**
 * 判断是否处于插件开发环境
 * @param dir 目标目录
 */
const getIsDev = (dir: string) => {
  if (process.env.NODE_ENV === 'development') {
    return true
  }

  const list = [
    'src',
    'tsconfig.json',
    'eslint.config.mjs',
    'eslint.config.js',
    '.prettierrc',
    'vite.config.ts',
    'tsdown.config.ts',
    'tsup.config.ts',
  ]

  return list.some(item => fs.existsSync(path.join(dir, item)))
}

/**
 * 递归删除目录
 * @param dirPath - 要删除的目录路径
 */
const removeDirectory = (dirPath: string) => {
  if (fs.existsSync(dirPath)) {
    fs.rmSync(dirPath, { recursive: true, force: true })
  }
}

/** 拒绝初始化时跟随项目目录内的符号链接写入项目外文件。 */
const assertSafeProjectPath = (dir: string, target: string) => {
  const root = path.resolve(dir)
  const relative = path.relative(root, path.resolve(target))
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error(`初始化目标必须位于项目目录内: ${target}`)
  }

  let current = fs.realpathSync(root)
  for (const segment of relative.split(path.sep).filter(Boolean)) {
    current = path.join(current, segment)
    try {
      if (fs.lstatSync(current).isSymbolicLink()) {
        throw new Error(`初始化拒绝写入符号链接路径: ${target}`)
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') break
      throw error
    }
  }
}

/** 以同目录临时文件替换内容，避免读者看到写入一半的配置文件。 */
const writeFileAtomically = (file: string, content: string) => {
  const existing = fs.existsSync(file) ? fs.statSync(file) : undefined
  const temp = path.join(
    path.dirname(file),
    `.${path.basename(file)}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
  )

  try {
    fs.writeFileSync(temp, content, { mode: existing?.mode })
    if (existing) fs.chmodSync(temp, existing.mode & 0o777)
    fs.renameSync(temp, file)
  } catch (error) {
    fs.rmSync(temp, { force: true })
    throw error
  }
}

/**
 * 创建基本目录
 * @param isDev - 是否处于开发环境
 * @param dir - 目标目录
 */
const createDir = (isDev: boolean, dir: string) => {
  const list = [
    'logs',
    'config',
    'data',
    'resource',
    'temp/console',
    'temp/html',
  ]

  list.forEach(item => {
    const dirPath = path.join(dir, '@karinjs', item)
    assertSafeProjectPath(dir, dirPath)
    if (!fs.existsSync(dirPath)) {
      fs.mkdirSync(dirPath, { recursive: true })
    }
  })

  if (isDev) return

  const example = path.join(dir, 'plugins', 'karin-plugin-example')
  assertSafeProjectPath(dir, example)
  if (!fs.existsSync(example)) {
    fs.mkdirSync(example, { recursive: true })
  }
}

/**
 * 创建或更新 .npmrc 文件
 * @param dir - 目标目录
 */
const npmrc = (dir: string) => {
  // TODO: 后续改为远程api拉取 动态更新
  const list = [
    'public-hoist-pattern[]=*sqlite3*',
    'public-hoist-pattern[]=*express*',
    'sqlite3_binary_host_mirror=https://registry.npmmirror.com/-/binary/sqlite3',
    'node_sqlite3_binary_host_mirror=https://registry.npmmirror.com/-/binary/sqlite3',
    'better_sqlite3_binary_host_mirror=https://registry.npmmirror.com/-/binary/better-sqlite3',
    'sass_binary_site=https://registry.npmmirror.com/-/binary/node-sass',
    'sharp_binary_host=https://registry.npmmirror.com/-/binary/sharp',
    'sharp_libvips_binary_host=https://registry.npmmirror.com/-/binary/sharp-libvips',
    'canvas_binary_host_mirror=https://registry.npmmirror.com/-/binary/canvas',
    '# 19以下版本',
    'puppeteer_download_host=https://registry.npmmirror.com/mirrors',
    '# 20以上版本',
    'PUPPETEER_DOWNLOAD_BASE_URL = https://registry.npmmirror.com/binaries/chrome-for-testing',
  ]

  const npmrc = path.join(dir, '.npmrc')
  assertSafeProjectPath(dir, npmrc)
  if (!fs.existsSync(npmrc)) {
    writeFileAtomically(npmrc, list.join('\n'))
    return
  }

  let data = fs.readFileSync(npmrc, 'utf-8')
  const dataLines = data.split('\n').map(line => line.trim())

  const newEntries = list.filter(item => {
    // 对于 public-hoist-pattern[] 这样的数组配置项，需要检查整行
    if (item.startsWith('public-hoist-pattern[]=')) {
      return !dataLines.includes(item)
    }
    // 对于普通配置项，检查键名
    const key = item.split('=')[0]
    return !data.includes(key)
  })

  /** 如果存在package-lock=false 则删除 */
  if (data.includes('package-lock=false')) {
    data = data.replace(/^package-lock=false.*\n?/gm, '')
    writeFileAtomically(npmrc, data)
  }

  /** 写入配置 */
  if (newEntries.length > 0) {
    writeFileAtomically(npmrc, `${data}\n${newEntries.join('\n')}`)
  }
}

/**
 * 创建 .pnpmfile.cjs 文件
 * @param isDev - 是否处于开发环境
 * @param dir - 目标目录
 */
const pnpmfile = (isDev: boolean, dir: string) => {
  if (isDev) return

  const pnpmfile = path.join(dir, '.pnpmfile.cjs')
  assertSafeProjectPath(dir, pnpmfile)
  if (fs.existsSync(pnpmfile)) return

  const content = [
    '// 清空对等依赖中的node-karin',
    'function readPackage (pkg, context) {',
    "  if (pkg?.['peerDependencies']?.['node-karin'] && pkg['peerDependencies']['node-karin'] !== 'file:./lib') {",
    "    delete pkg['peerDependencies']['node-karin']",
    '  }',
    '  return pkg',
    '}',
    'module.exports = {',
    '  hooks: {',
    '    readPackage',
    '  },',
    '}',
  ].join('\n')

  writeFileAtomically(pnpmfile, content)
}

/**
 * 创建或更新 .env 文件
 * @param dir - 目标目录
 */
const createOrUpdateEnv = (dir: string) => {
  /** 生成密码学安全的随机鉴权密钥 */
  const generateRandomKey = (type: 'http' | 'ws') => {
    if (type === 'http' && process.env.HTTP_AUTH_KEY) {
      return process.env.HTTP_AUTH_KEY
    }
    if (type === 'ws' && process.env.WS_SERVER_AUTH_KEY) {
      return process.env.WS_SERVER_AUTH_KEY
    }

    return randomBytes(32).toString('hex')
  }

  const envData = [
    '# 是否启用HTTP',
    'HTTP_ENABLE=true',
    '# HTTP监听端口',
    'HTTP_PORT=7777',
    '# HTTP监听地址',
    'HTTP_HOST=0.0.0.0',
    '# HTTP鉴权秘钥 仅用于karin自身Api',
    `HTTP_AUTH_KEY=${generateRandomKey('http')}`,
    '# ws_server鉴权秘钥',
    `WS_SERVER_AUTH_KEY=${generateRandomKey('ws')}`,
    '\n',
    '# 是否启用Redis 关闭后将使用内部虚拟Redis',
    'REDIS_ENABLE=true',
    '# 重启是否调用pm2 如果不调用则会直接关机 此配置适合有进程守护的程序',
    'PM2_RESTART=true',
    '\n',
    '# 日志等级',
    'LOG_LEVEL=info',
    '# 日志保留天数',
    'LOG_DAYS_TO_KEEP=7',
    '# 日志文件最大大小 如果此项大于0则启用日志分割',
    'LOG_MAX_LOG_SIZE=0',
    '# logger.fnc颜色',
    'LOG_FNC_COLOR="#E1D919"',
    '# 日志实时Api最多支持同时连接数',
    'LOG_API_MAX_CONNECTIONS=5',
    '\n',
    '# ffmpeg',
    'FFMPEG_PATH=',
    '# ffprobe',
    'FFPROBE_PATH=',
    '# ffplay',
    'FFPLAY_PATH=',
    'RUNTIME=node',
    'NODE_ENV=production',
    'TSX_WATCH=false',
  ]

  const env = path.join(dir, '.env')
  assertSafeProjectPath(dir, env)
  if (!fs.existsSync(env)) {
    writeFileAtomically(env, envData.join('\n'))
    return
  }

  const value = fs.readFileSync(env, 'utf-8')
  const newEntries = envData.filter(item => {
    if (item.includes('#')) return false
    const key = item.split('=')[0]
    return !value.includes(key)
  })

  if (newEntries.length > 0) {
    writeFileAtomically(env, `${value}\n${newEntries.join('\n')}`)
  }
}

/**
 * 创建或更新 pnpm-workspace.yaml 文件
 * 写入 pnpm v9 ~ v12 的通用兼容配置 详见 ./workspace
 * 只改动需要变化的键 保留用户自定义的配置与注释
 * @param isDev - 是否处于开发环境
 * @param dir - 目标目录
 */
export const createWorkspace = (isDev: boolean, dir: string) => {
  const workspace = path.join(dir, 'pnpm-workspace.yaml')
  assertSafeProjectPath(dir, workspace)
  const version = getPnpmVersion()
  const engineStrict = version && version.major >= 11 ? getPnpmEngineStrict() : undefined
  updateYamlFile<WorkspaceData>(workspace, data => applyKarinWorkspace(data, { isDev, version, engineStrict }))
}

/**
 * 生成配置文件
 * @param dir - 目标目录
 */
const createConfigFile = (dir: string, force = false) => {
  /* @vite-ignore */
  const pkgDir = fileURLToPath(new URL('../..', import.meta.url))
  const defCfgCandidates = [
    path.join(pkgDir, 'default', 'config'),
    path.resolve(pkgDir, 'core', 'default', 'config'),
  ]
  const defCfg = defCfgCandidates.find(candidate => fs.existsSync(candidate)) || defCfgCandidates[0]
  /** 读取默认目录下的所有json文件 遍历复制到目标目录 */
  const files = fs.readdirSync(defCfg)
  files.forEach(file => {
    /** 忽略非json文件 */
    if (!file.endsWith('.json')) return
    /** 默认配置文件路径 */
    const filePath = path.join(defCfg, file)
    /** 目标配置目录 */
    const targetPath = path.join(dir, '@karinjs', 'config')
    /** 目标配置文件路径 */
    const targetFile = path.join(targetPath, file)
    assertSafeProjectPath(dir, targetFile)
    /** 如果目标配置文件不存在，则复制默认配置文件 */
    if (!fs.existsSync(targetFile)) {
      writeFileAtomically(targetFile, fs.readFileSync(filePath, 'utf-8'))
      return
    }

    /** 如果已存在 则合并一下配置 */
    const defData = fs.readFileSync(filePath, 'utf-8')
    const defParsed = JSON.parse(defData)
    const targetData = fs.readFileSync(targetFile, 'utf-8')
    let targetParsed: unknown
    try {
      targetParsed = JSON.parse(targetData)
    } catch (error) {
      if (!force || !(error instanceof SyntaxError)) throw error

      const backup = path.join(
        path.dirname(targetFile),
        `.${path.basename(targetFile)}.invalid-${Date.now()}-${randomBytes(4).toString('hex')}.bak`
      )
      assertSafeProjectPath(dir, backup)
      fs.renameSync(targetFile, backup)
      writeFileAtomically(targetFile, defData)
      return
    }

    /**
     * 如果默认配置是数组类型 (如 privates.json、groups.json)
     * 直接保留用户的现有配置，避免使用 spread 运算符将数组转换为对象
     */
    if (Array.isArray(defParsed)) {
      if (!Array.isArray(targetParsed)) {
        writeFileAtomically(targetFile, JSON.stringify(defParsed, null, 2))
      }
      return
    }

    const targetObject = targetParsed !== null && typeof targetParsed === 'object' ? targetParsed : {}
    const mergedData = { ...defParsed, ...targetObject }
    if (file.includes('pm2.json')) {
      mergedData.apps[0].script = 'index.mjs'
    }

    writeFileAtomically(targetFile, JSON.stringify(mergedData, null, 2))
  })
}

/**
 * 修改package.json
 * @param isDev - 是否处于开发环境
 * @param dir - 目标目录
 */
const modifyPackageJson = (isDev: boolean, dir: string) => {
  const pkgDir = path.join(dir, 'package.json')
  assertSafeProjectPath(dir, pkgDir)
  const pkg = (() => {
    try {
      return JSON.parse(fs.readFileSync(pkgDir, 'utf-8'))
    } catch {
      return {}
    }
  })()

  // 永恒是猪 scripts都为空
  if (!pkg.scripts) pkg.scripts = {}
  if (!pkg.name) pkg.name = 'karin-project'
  if (!pkg.version) pkg.version = '1.0.0'
  pkg.type = 'module'

  if (!isDev) {
    if (!pkg.scripts.ki) pkg.scripts.ki = 'ki'
    if (!pkg.scripts.karin) pkg.scripts.karin = 'ki'
    if (!pkg.scripts.app) pkg.scripts.app = 'node index.mjs'
    if (!pkg.scripts.start) pkg.scripts.start = 'node index.mjs'
    if (!pkg.scripts.pm2) pkg.scripts.pm2 = 'pm2 start @karinjs/config/pm2.json'
    if (!pkg.scripts.stop) pkg.scripts.stop = 'ki stop'
    if (!pkg.scripts.rs) pkg.scripts.rs = 'ki rs'
    if (!pkg.scripts.log) pkg.scripts.log = 'ki log'
    if (!pkg.scripts.up) pkg.scripts.up = 'ki up'
    pkg.main = MAIN
  }

  if (!isDev && !pkg?.dependencies?.['node-karin']) {
    if (!pkg.dependencies) pkg.dependencies = {}
    pkg.dependencies['node-karin'] = 'latest'
  }

  /** pnpm10无力适配... */
  if (pkg.pnpm) delete pkg.pnpm
  /**
   * pnpm 10+ 的 pnpm init 会写入 devEngines (托管node版本)
   * pnpm 12 的 pnpm init 还会写入 packageManager (锁定pnpm版本)
   * 二者都会让 pnpm 自动下载/切换运行时版本 与 karin 的部署方式冲突 统一移除
   */
  if (pkg.devEngines) delete pkg.devEngines
  if (typeof pkg.packageManager === 'string' && pkg.packageManager.startsWith('pnpm@')) delete pkg.packageManager
  writeFileAtomically(pkgDir, JSON.stringify(pkg, null, 2))
  return pkg
}

/**
 * 生成入口文件
 * @param isDev - 是否处于开发环境
 * @param dir - 目标目录
 */
const createEntryFile = (isDev: boolean, dir: string) => {
  /** 处于开发环境 */
  if (isDev) {
    if (fs.existsSync(path.join(dir, 'src'))) {
      const devEntry = path.join(dir, 'src', 'app.ts')
      assertSafeProjectPath(dir, devEntry)
      if (!fs.existsSync(devEntry)) {
        writeFileAtomically(devEntry, "import('node-karin/start')")
      }
    }
  }

  const entryFile = path.join(dir, 'index.mjs')
  assertSafeProjectPath(dir, entryFile)
  if (fs.existsSync(entryFile)) return
  writeFileAtomically(entryFile, `(() => {
  import('node-karin/start')
})()
`)
}

/**
 * 如果强制更新，删除指定的文件和目录
 * @param dir - 目标目录
 */
const removeFilesIfForced = (dir: string) => {
  // 只清理可再生成的临时状态，保留配置、凭据、业务数据、日志与入口代码。
  const tempPath = path.join(dir, '@karinjs', 'temp')
  assertSafeProjectPath(dir, tempPath)
  removeDirectory(tempPath)
}

/**
 * 如果强制更新工作区包，只删除框架运行时文件
 * @param dir - 工作区包目录
 */
const removeWorkspaceFilesIfForced = (dir: string) => {
  removeFilesIfForced(dir)
}

/**
 * 比较绝对路径
 * @param first - 第一个路径
 * @param second - 第二个路径
 */
export const isSamePath = (first: string, second: string) => {
  const firstPath = path.resolve(first)
  const secondPath = path.resolve(second)
  return path.relative(firstPath, secondPath) === '' && path.relative(secondPath, firstPath) === ''
}

export interface WorkspaceContext {
  root: string
  packageDir?: string
  candidateDir?: string
}

/** 查找当前目录所在的 pnpm workspace 根目录。 */
const findWorkspaceRoot = (dir: string) => {
  let root = path.resolve(dir)
  while (root !== path.dirname(root)) {
    if (fs.existsSync(path.join(root, 'pnpm-workspace.yaml'))) return root
    root = path.dirname(root)
  }
}

/**
 * 识别 pnpm workspace 中的当前包。
 * 不依赖 npm_package_json，因为 pnpm 的 filter exec 和部分 pnpm run 版本不会提供它。
 */
export const getWorkspaceContext = (cwd = process.cwd()): WorkspaceContext | undefined => {
  const currentDir = path.resolve(cwd)
  const root = findWorkspaceRoot(currentDir)
  if (!root) return
  if (isSamePath(root, currentDir)) return { root }

  const candidates: string[] = []
  let candidate = currentDir
  while (!isSamePath(candidate, root)) {
    const relative = path.relative(root, candidate)
    if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) break
    if (fs.existsSync(path.join(candidate, 'package.json'))) candidates.push(candidate)
    const parent = path.dirname(candidate)
    if (isSamePath(parent, root)) break
    candidate = parent
  }

  if (candidates.length === 0) return { root }

  try {
    const packages = execSync('pnpm --recursive list --depth=-1 --parseable', {
      cwd: root,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).toString().split(/\r?\n/)
    const packageDir = candidates.find(dir => packages.some(item => item && isSamePath(item, dir)))
    return { root, packageDir, candidateDir: candidates[0] }
  } catch (error) {
    throw new Error(`无法确认当前目录是否属于 pnpm workspace: ${root}`, { cause: error })
  }
}

/**
 * 入口函数
 * @param force - 是否强制初始化
 * @param dev - 是否开发模式
 */
export const init = async (force?: boolean) => {
  const workspace = getWorkspaceContext()
  const packageDir = workspace?.packageDir
  if (packageDir) {
    const isDev = getIsDev(packageDir)
    if (force) removeWorkspaceFilesIfForced(packageDir)
    createDir(isDev, packageDir)
    createConfigFile(packageDir, force)
    createOrUpdateEnv(packageDir)
    createEntryFile(isDev, packageDir)

    if (process.env.KARIN_CLI) {
      console.log('[cli] 初始化完成 请使用 pnpm app 启动项目')
      process.exit(0)
    }

    return
  }

  // INIT_CWD 通常指向过滤命令的 workspace 根目录，不能覆盖当前包目录。
  const dir = workspace
    ? path.resolve(workspace.candidateDir || process.cwd())
    : path.resolve(process.env.INIT_CWD || process.cwd())
  const isDev = getIsDev(dir)

  // 如果是强制更新，先删除指定的文件和目录
  if (force) {
    removeFilesIfForced(dir)
  }

  createDir(isDev, dir)
  createWorkspace(isDev, dir)
  createConfigFile(dir, force)
  modifyPackageJson(isDev, dir)
  npmrc(dir)
  pnpmfile(isDev, dir)
  createEntryFile(isDev, dir)
  createOrUpdateEnv(dir)

  /** 删掉pnpm-lock.yaml */
  if (fs.existsSync(path.join(dir, 'pnpm-lock.yaml'))) {
    execSync('pnpm install --force', {
      stdio: 'inherit',
      cwd: dir,
    })
  }

  if (process.env.KARIN_CLI) {
    console.log('[cli] 初始化完成 请使用 pnpm app 启动项目')
    process.exit(0)
  }
}

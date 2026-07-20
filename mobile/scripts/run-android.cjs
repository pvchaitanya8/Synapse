const { existsSync } = require('node:fs')
const http = require('node:http')
const path = require('node:path')
const { spawn, spawnSync } = require('node:child_process')

const mobileRoot = path.resolve(__dirname, '..')
const workspaceRoot = path.dirname(mobileRoot)
const expoCli = require.resolve('expo/bin/cli')

function run(command, args, options = {}) {
  return spawnSync(command, args, {
    encoding: 'utf8',
    ...options,
  })
}

function firstExisting(candidates, marker) {
  return candidates.find((candidate) => candidate && existsSync(path.join(candidate, marker)))
}

function findShortWorkspaceRoot() {
  const mappings = run('subst.exe', []).stdout ?? ''
  const mappingPattern = /^([A-Z]:)\\: => (.+)$/gim
  const normalizedWorkspace = path.resolve(workspaceRoot).toLowerCase()

  for (const match of mappings.matchAll(mappingPattern)) {
    if (path.resolve(match[2]).toLowerCase() === normalizedWorkspace) {
      return `${match[1]}\\`
    }
  }

  const driveLetters = ['S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z', 'R', 'Q', 'P']
  const driveLetter = driveLetters.find((letter) => !existsSync(`${letter}:\\`))

  if (!driveLetter) {
    throw new Error('No free drive letter is available for the short Android build path.')
  }

  const result = run('subst.exe', [`${driveLetter}:`, workspaceRoot], { stdio: 'inherit' })
  if (result.status !== 0) {
    throw new Error(`Could not map ${workspaceRoot} to ${driveLetter}:`)
  }

  return `${driveLetter}:\\`
}

function buildEnvironment() {
  const programFiles = process.env.ProgramFiles ?? 'C:\\Program Files'
  const localAppData = process.env.LOCALAPPDATA
  const javaHome = firstExisting(
    [
      process.env.JAVA_HOME,
      path.join(programFiles, 'Android', 'Android Studio', 'jbr'),
      path.join(programFiles, 'Android', 'Android Studio', 'jre'),
    ],
    path.join('bin', 'java.exe'),
  )
  const androidHome = firstExisting(
    [
      process.env.ANDROID_HOME,
      process.env.ANDROID_SDK_ROOT,
      localAppData && path.join(localAppData, 'Android', 'Sdk'),
    ],
    path.join('platform-tools', 'adb.exe'),
  )

  if (!javaHome) {
    throw new Error('Android Studio JDK was not found. Install Android Studio or set JAVA_HOME.')
  }
  if (!androidHome) {
    throw new Error('Android SDK was not found. Install it in Android Studio or set ANDROID_HOME.')
  }

  const nodeOptions = [process.env.NODE_OPTIONS, '--dns-result-order=ipv4first']
    .filter(Boolean)
    .join(' ')

  return {
    ...process.env,
    JAVA_HOME: javaHome,
    ANDROID_HOME: androidHome,
    ANDROID_SDK_ROOT: androidHome,
    NODE_OPTIONS: nodeOptions,
    REACT_NATIVE_PACKAGER_HOSTNAME: '127.0.0.1',
    Path: [
      path.join(javaHome, 'bin'),
      path.join(androidHome, 'platform-tools'),
      path.join(androidHome, 'emulator'),
      process.env.Path,
    ].filter(Boolean).join(path.delimiter),
  }
}

function resolvePort(args) {
  const portIndex = args.findIndex((argument) => argument === '--port' || argument === '-p')
  const requestedPort = portIndex >= 0 ? Number(args[portIndex + 1]) : 8081

  if (!Number.isInteger(requestedPort) || requestedPort < 1 || requestedPort > 65535) {
    throw new Error(`Invalid Metro port: ${args[portIndex + 1]}`)
  }

  return requestedPort
}

function isMetroReady(port) {
  return new Promise((resolve) => {
    const request = http.get(
      {
        hostname: '127.0.0.1',
        port,
        path: '/status',
        timeout: 750,
      },
      (response) => {
        let body = ''
        response.setEncoding('utf8')
        response.on('data', (chunk) => {
          body += chunk
        })
        response.on('end', () => resolve(body.includes('packager-status:running')))
      },
    )
    request.on('timeout', () => {
      request.destroy()
      resolve(false)
    })
    request.on('error', () => resolve(false))
  })
}

async function waitForMetro(port, child) {
  const deadline = Date.now() + 30_000

  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Metro exited before it became ready (exit code ${child.exitCode}).`)
    }
    if (await isMetroReady(port)) {
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 500))
  }

  throw new Error(`Metro did not become ready on 127.0.0.1:${port} within 30 seconds.`)
}

function runAdb(environment, args) {
  const adb = path.join(environment.ANDROID_HOME, 'platform-tools', 'adb.exe')
  return spawnSync(adb, args, { env: environment, stdio: 'inherit' })
}

async function main() {
  const environment = buildEnvironment()
  const shortWorkspaceRoot = process.platform === 'win32'
    ? findShortWorkspaceRoot()
    : `${workspaceRoot}${path.sep}`
  const shortMobileRoot = path.join(shortWorkspaceRoot, 'mobile')

  console.log(`Android build workspace: ${shortMobileRoot}`)
  console.log(`Java: ${environment.JAVA_HOME}`)
  console.log(`Android SDK: ${environment.ANDROID_HOME}`)

  const args = process.argv.slice(2)
  if (args.includes('--help') || args.includes('-h')) {
    const helpResult = spawnSync(process.execPath, [expoCli, 'run:android', ...args], {
      cwd: shortMobileRoot,
      env: environment,
      stdio: 'inherit',
    })
    process.exitCode = helpResult.status ?? 1
    return
  }

  const port = resolvePort(args)
  const manageBundler = !args.includes('--no-bundler')
  let metroProcess = null

  if (manageBundler && !(await isMetroReady(port))) {
    metroProcess = spawn(
      process.execPath,
      [expoCli, 'start', '--dev-client', '--localhost', '--port', String(port)],
      {
        cwd: shortMobileRoot,
        env: environment,
        stdio: 'inherit',
      },
    )
    await waitForMetro(port, metroProcess)
  }

  const runArgs = args.includes('--no-bundler') ? args : ['--no-bundler', ...args]
  const result = spawnSync(
    process.execPath,
    [expoCli, 'run:android', ...runArgs],
    {
      cwd: shortMobileRoot,
      env: environment,
      stdio: 'inherit',
    },
  )

  if (result.error) {
    metroProcess?.kill()
    throw result.error
  }
  if (result.status !== 0) {
    metroProcess?.kill()
    process.exitCode = result.status ?? 1
    return
  }

  if (manageBundler) {
    const reverseResult = runAdb(environment, [
      'reverse',
      `tcp:${port}`,
      `tcp:${port}`,
    ])
    if (reverseResult.status !== 0) {
      metroProcess?.kill()
      throw new Error('Could not forward the Metro port to the Android device.')
    }

    const encodedBundleUrl = encodeURIComponent(`http://127.0.0.1:${port}`)
    const launchResult = runAdb(environment, [
      'shell',
      'am',
      'start',
      '-a',
      'android.intent.action.VIEW',
      '-d',
      `exp+synapse-app://expo-development-client/?url=${encodedBundleUrl}`,
      'com.synapse.app',
    ])
    if (launchResult.status !== 0) {
      metroProcess?.kill()
      throw new Error('Synapse was installed but could not be launched on the Android device.')
    }
  }

  if (metroProcess) {
    await new Promise((resolve) => metroProcess.once('exit', resolve))
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})

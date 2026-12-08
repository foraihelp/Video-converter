import { app, shell, BrowserWindow, ipcMain, dialog } from 'electron'
import { rmSync, statSync } from 'node:fs'
import { join, dirname, basename, extname } from 'node:path'
import { is } from './env'
import { probeFile } from './probe'
import { runConversion, type ConvertRunHandle } from './convert'
import { freeOutputPath } from './outputPath'
import { setupAutoUpdater } from './updater'
import { getContainerDefinition } from './codecs'
import { createPreviewProxy, registerPreviewFile, startPreviewServer, stopPreview } from './preview'
import { setupDownloader } from './ytdlp'
import { setupKaraoke } from './karaoke'
import { setupSpatial } from './spatial'
import { probeOverlayImage, renderEffectsPreview, stopEffectsPreview } from './compose'
import type {
  EffectsPreviewRequest,
  OutputContainer,
  ProbeResult,
  StartJobRequest
} from '../shared/types'

const KNOWN_EXTENSIONS = /\.(mov|mkv|mp4|avi|ts|m2ts|webm|mp3|wav)$/i

const activeJobs = new Map<string, ConvertRunHandle>()

/** Strips characters Windows/macOS filesystems reject, and collapses empty results to a fallback. */
function sanitizeFileBaseName(name: string): string {
  const cleaned = name
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '')
    .replace(/\.+$/, '')
    .trim()
  return cleaned.length > 0 ? cleaned : 'output'
}

/** Removes the half-written result of a job that failed or was canceled. */
function removePartial(outputPath: string): void {
  try {
    rmSync(outputPath, { force: true })
  } catch {
    // It stays behind; the next run simply takes the next free name.
  }
}

/** How big the source and the result are, for the savings shown in the queue. */
function fileSizes(inputPath: string, outputPath: string): { inputBytes?: number; outputBytes?: number } {
  try {
    return { inputBytes: statSync(inputPath).size, outputBytes: statSync(outputPath).size }
  } catch {
    return {}
  }
}

function createWindow(): void {
  const mainWindow = new BrowserWindow({
    width: 1180,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    show: false,
    autoHideMenuBar: true,
    icon: join(__dirname, '../../build/icon.png'),
    webPreferences: {
      preload: join(__dirname, '../preload/index.mjs'),
      sandbox: false
    }
  })

  mainWindow.on('ready-to-show', () => {
    mainWindow.show()
  })

  mainWindow.webContents.setWindowOpenHandler((details) => {
    shell.openExternal(details.url)
    return { action: 'deny' }
  })

  if (is.dev && process.env.ELECTRON_RENDERER_URL) {
    mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }

  registerIpcHandlers(mainWindow)
  setupAutoUpdater(mainWindow)
}

function registerIpcHandlers(mainWindow: BrowserWindow): void {
  ipcMain.handle('dialog:openFiles', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Select video or audio files',
      properties: ['openFile', 'multiSelections'],
      filters: [
        {
          name: 'Video and audio files',
          extensions: ['mov', 'mp4', 'mxf', 'avi', 'mkv', 'm4v', 'webm', 'wmv', 'mts', 'm2ts', 'ts', 'mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'opus', 'wma', 'aiff']
        },
        { name: 'All files', extensions: ['*'] }
      ]
    })
    return result.canceled ? [] : result.filePaths
  })

  ipcMain.handle('dialog:openImage', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Choose an image to overlay',
      properties: ['openFile'],
      filters: [
        { name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif'] },
        { name: 'All files', extensions: ['*'] }
      ]
    })
    return result.canceled ? null : result.filePaths[0]
  })

  ipcMain.handle('compose:preview', (_evt, request: EffectsPreviewRequest) =>
    renderEffectsPreview(request)
  )

  ipcMain.handle('compose:imageInfo', (_evt, imagePath: string) => probeOverlayImage(imagePath))

  ipcMain.handle('dialog:chooseOutputDir', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Choose output folder',
      properties: ['openDirectory', 'createDirectory']
    })
    return result.canceled ? null : result.filePaths[0]
  })

  ipcMain.handle('probe:file', async (_evt, filePath: string): Promise<ProbeResult | null> => {
    try {
      return await probeFile(filePath)
    } catch {
      return null
    }
  })

  ipcMain.handle(
    'convert:suggestOutputPath',
    (_evt, inputPath: string, outputDir: string, suffix: string, container: OutputContainer) => {
      const base = basename(inputPath, extname(inputPath))
      const ext = getContainerDefinition(container).extension
      return join(outputDir, `${sanitizeFileBaseName(base + suffix)}.${ext}`)
    }
  )

  ipcMain.handle(
    'convert:renameOutput',
    (_evt, currentOutputPath: string, newBaseName: string, container: OutputContainer) => {
      const dir = dirname(currentOutputPath)
      const base = sanitizeFileBaseName(newBaseName.replace(KNOWN_EXTENSIONS, ''))
      const ext = getContainerDefinition(container).extension
      return join(dir, `${base}.${ext}`)
    }
  )

  ipcMain.handle('convert:start', async (_evt, request: StartJobRequest) => {
    const { jobId, inputPath, options, trim } = request
    // Decided now, when the job starts, so it also sees what earlier jobs in the queue have written.
    // Nothing exists at this path, so it is safe to remove it again if the job does not finish.
    const outputPath = freeOutputPath(request.outputPath)

    const handle = await runConversion({
      inputPath,
      outputPath,
      options,
      trim,
      onProgress: (fraction) => {
        mainWindow.webContents.send('convert:progress', { jobId, progress: fraction })
      },
      onDone: (result) => {
        activeJobs.delete(jobId)
        if (!result.success) removePartial(outputPath)
        mainWindow.webContents.send('convert:done', {
          jobId,
          success: result.success,
          error: result.error,
          ...(result.success ? fileSizes(inputPath, outputPath) : {})
        })
      }
    })

    activeJobs.set(jobId, handle)
    return { outputPath }
  })

  ipcMain.handle('convert:cancel', (_evt, jobId: string) => {
    activeJobs.get(jobId)?.cancel()
    activeJobs.delete(jobId)
  })

  ipcMain.handle('app:getVersion', () => app.getVersion())

  ipcMain.handle('preview:register', (_evt, filePath: string) => registerPreviewFile(filePath))

  ipcMain.handle(
    'preview:proxy',
    async (_evt, filePath: string): Promise<{ ok: true; url: string } | { ok: false; error: string }> => {
      try {
        return { ok: true, url: await createPreviewProxy(filePath) }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }
  )
}

app.whenReady().then(async () => {
  await startPreviewServer()
  setupDownloader(() => BrowserWindow.getAllWindows()[0] ?? null)
  setupKaraoke(() => BrowserWindow.getAllWindows()[0] ?? null)
  setupSpatial(() => BrowserWindow.getAllWindows()[0] ?? null)
  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('will-quit', stopPreview)
app.on('will-quit', stopEffectsPreview)

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

import type { FileDocAssetReservation } from '@pulpo/contracts'
import * as Crypto from 'expo-crypto'
import { File } from 'expo-file-system'
import { apiRequest, apiUrl, nativeAuthorizationHeaders } from '../../../api/client'
import { currentNamespace, officeDownload } from '../api'

function rasterType(base64: string) {
  if (base64.startsWith('iVBORw0KGgo')) return 'image/png'
  if (base64.startsWith('/9j/')) return 'image/jpeg'
  if (base64.startsWith('R0lGOD')) return 'image/gif'
  if (base64.startsWith('UklGR') && base64.slice(11, 16) === 'XRUJQ') return 'image/webp'
  throw new Error('Choose a JPEG, PNG, GIF or WebP image.')
}

export async function editorAsset(namespace: string, id: string, sha256: string) {
  if (namespace !== currentNamespace() || !/^[a-f0-9]{64}$/.test(sha256)) throw new Error('Invalid asset')
  const file = await officeDownload(id, sha256, 'assets/' + sha256, { key: `asset:${id}:${sha256}`, version: sha256 })
  if (file.size > 50 * 1024 * 1024) throw new Error('Image too large.')
  const data = await file.base64()
  if (currentNamespace() !== namespace) throw new Error('Account changed.')
  return `data:${rasterType(data)};base64,${data}`
}

export async function uploadEditorImage(id: string, image: { uri: string; width: number; height: number }) {
  const namespace = currentNamespace()
  function check() {
    if (!namespace || namespace !== currentNamespace()) throw new Error('Account changed.')
  }
  const file = new File(image.uri)
  if (file.size > 50 * 1024 * 1024) throw new Error('Choose an image smaller than 50 MB.')
  const mimeType = rasterType(await file.base64())
  const hash = await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, await file.bytes())
  const sha256 = Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('')
  const asset = { sha256, mimeType, width: image.width, height: image.height }
  const path = `/api/files/${encodeURIComponent(id)}/assets`
  check()
  const reservation = await apiRequest<FileDocAssetReservation>(path, { method: 'POST', body: { ...asset, sizeBytes: file.size } })
  if (reservation.uploadUrl) {
    check()
    const url = apiUrl(reservation.uploadUrl)
    const result = await file.upload(url, { httpMethod: 'PUT', mimeType, headers: { ...reservation.uploadHeaders, ...nativeAuthorizationHeaders(url) } })
    if (result.status < 200 || result.status >= 300) throw new Error('Image upload failed.')
    check()
    await apiRequest(path + '/' + sha256 + '/confirm', { method: 'POST', timeoutMs: 120_000 })
  }
  check()
  return asset
}

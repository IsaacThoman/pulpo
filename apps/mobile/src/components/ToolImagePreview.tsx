import { useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Image, Platform, Text, View, type ColorValue } from 'react-native'
import type { ToolImagePreview as Preview } from '@pulpo/contracts'
import { cachedAttachmentThumbnailUri, downloadAttachmentThumbnail, evictCachedAttachmentThumbnail } from '../features/chat/api'

export function ToolImagePreview({ preview, expanded, mutedColor }: {
  preview?: Preview
  expanded: boolean
  mutedColor: ColorValue
}) {
  return expanded && preview ? <Thumbnail key={preview.attachmentId} preview={preview} mutedColor={mutedColor} /> : null
}

function Thumbnail({ preview, mutedColor }: { preview: Preview; mutedColor: ColorValue }) {
  const [uri, setUri] = useState(() => cachedAttachmentThumbnailUri(preview.attachmentId))
  const [failed, setFailed] = useState(false)
  const [retryCount, setRetryCount] = useState(0)
  const fromCacheRef = useRef(Boolean(uri))
  useEffect(() => {
    const cached = cachedAttachmentThumbnailUri(preview.attachmentId)
    if (cached) {
      fromCacheRef.current = true
      setUri(cached)
      return
    }
    fromCacheRef.current = false
    let cancelled = false
    void downloadAttachmentThumbnail(preview.attachmentId).then((file) => {
      if (!cancelled) setUri(file.uri)
    }).catch(() => {
      if (!cancelled) setFailed(true)
    })
    return () => { cancelled = true }
  }, [preview.attachmentId, retryCount])

  if (failed) return <Text accessibilityRole="text" style={{ color: mutedColor, fontSize: 12 }}>Image preview unavailable</Text>
  return (
    // Android reserves the image's height while it loads, so expanding work doesn't shift the transcript twice.
    <View style={{ width: '100%', height: uri || Platform.OS === 'android' ? 192 : 96, overflow: 'hidden', borderRadius: 6, justifyContent: 'center' }}>
      {uri ? <Image
        accessibilityLabel={preview.name}
        source={{ uri }}
        resizeMode="contain"
        onError={() => {
          if (fromCacheRef.current) {
            fromCacheRef.current = false
            evictCachedAttachmentThumbnail(preview.attachmentId)
            setUri(undefined)
            setRetryCount((count) => count + 1)
            return
          }
          setFailed(true)
        }}
        style={{ width: '100%', height: 192 }}
      /> : <ActivityIndicator accessibilityLabel="Loading image preview" color={mutedColor} />}
    </View>
  )
}

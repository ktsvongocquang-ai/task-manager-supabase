import { uploadFile } from '../../utils/uploadUtils'
import { compressImageToBlob } from '../../utils/imageCompress'

const extOf = (b: Blob) => (b.type.includes('jpeg') ? 'jpg' : b.type.includes('png') ? 'png' : 'webp')

/** Nén (1600px) rồi tải ảnh lỗi / hoá đơn của hạng mục lên bucket project-media. */
export async function uploadIssuePhoto(projectId: string, file: File, kind: string): Promise<string | null> {
    const blob = await compressImageToBlob(file, 1600, 0.82)
    return uploadFile(blob, 'project-media', `hang-muc/${projectId}/${kind}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.${extOf(blob)}`)
}

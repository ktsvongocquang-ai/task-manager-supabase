import { useState } from 'react'
import { thumbUrl } from './thumbUrl'

/** Ảnh thu nhỏ cho danh sách: tải bản ~10–20KB thay vì ảnh gốc 100–200KB; lỗi thì quay về ảnh gốc. */
export const ThumbImg = ({ src, w = 300, alt = '', className }: { src: string; w?: number; alt?: string; className?: string }) => {
    const [raw, setRaw] = useState(false)
    return <img src={raw ? src : thumbUrl(src, w)} alt={alt} loading="lazy" decoding="async" className={className} onError={() => { if (!raw) setRaw(true) }} />
}

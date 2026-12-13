import type { ManuscriptorApi } from '../shared/api'

declare global {
  interface Window {
    manuscriptor: ManuscriptorApi
  }
}

export {}

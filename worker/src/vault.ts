import { DurableObject } from 'cloudflare:workers'

export class VaultDurableObject extends DurableObject<Env> {}

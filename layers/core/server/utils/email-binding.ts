// Its own module, so a test can replace the Worker binding without a Worker.

/** The `EMAIL` binding of the running Worker. Undefined in Node, such as tests. */
export async function emailBinding(): Promise<SendEmail | undefined> {
  if (typeof navigator === 'undefined' || navigator.userAgent !== 'Cloudflare-Workers')
    return undefined
  // Load the platform module only inside Workers. Node has no such module.
  const { env } = await import('cloudflare:workers')
  return Reflect.get(env, 'EMAIL') as SendEmail | undefined
}

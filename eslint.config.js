import antfu from '@antfu/eslint-config'

const noSetUserSessionSecureRule = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Refuse `secure` inside `setUserSession`; use `setSecureSession` so keys replace and delete cleanly',
    },
    messages: {
      secureMerge: '`setUserSession` merges `secure` with defu, so it cannot delete keys and keeps fields this write leaves out. Use `setSecureSession` from `#layers/pro-saas/server/utils/secure-session`.',
    },
    schema: [],
  },
  create(context) {
    return {
      CallExpression(node) {
        if (node.callee.type !== 'Identifier' || node.callee.name !== 'setUserSession')
          return
        const data = node.arguments[1]
        if (data?.type !== 'ObjectExpression')
          return
        for (const property of data.properties) {
          if (property.type !== 'Property' || property.computed || !property.key)
            continue
          const key = property.key.type === 'Identifier' ? property.key.name : property.key.value
          if (key === 'secure')
            context.report({ node: property, messageId: 'secureMerge' })
        }
      },
    }
  },
}

export default antfu({
  rules: {
    'unicorn/prefer-node-protocol': 'off',
    'node/prefer-global': 'off',
    'node/prefer-global/buffer': 'off',
    'no-restricted-globals': 'off',
  },
}, {
  files: ['**/*.ts', '**/*.mts', '**/*.js', '**/*.mjs'],
  plugins: {
    'requestindexing-seams': {
      rules: {
        'no-set-user-session-secure': noSetUserSessionSecureRule,
      },
    },
  },
  rules: {
    'requestindexing-seams/no-set-user-session-secure': 'error',
  },
}, {
  files: ['**/*.vue'],
  rules: {
    // A single-file component with both `<script>` and `<script setup>` is not
    // one module. `import/first` reads it as one, so its autofix hoists the
    // setup imports above the module block and drags the module block's exports
    // into `<script setup>`, where Vue cannot compile them.
    'import/first': 'off',
  },
}, {
  files: ['pnpm-workspace.yaml'],
  rules: {
    // Nuxt tools retain TypeScript 6 alongside the native TypeScript 7 checker.
    'pnpm/yaml-no-duplicate-catalog-item': ['error', { checkDuplicates: 'exact-version' }],
  },
})

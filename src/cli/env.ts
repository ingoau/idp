// Set before anything imports the logger: the CLI only wants warnings and errors in its output.
process.env.IDP_LOG_LEVEL ??= 'warn';

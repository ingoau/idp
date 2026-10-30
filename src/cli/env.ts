// Set before anything imports the logger: the CLI only wants warnings and errors in its output.
process.env.IDP_LOG_LEVEL ??= 'warn';
// Files the CLI makes (the database, backups) are private to the user idp runs as.
process.umask(0o077);

import { isMainThread } from 'node:worker_threads'
// One bundle for the data service and query workers. The two roles share
// code on disk, while each worker keeps a private database connection.
if (isMainThread) require('./native-bridge')
else require('./queries')

package interpreter

import "fmt"

// Preview runs show what a change would do (the editor runs the program with
// each blend mode while the dial turns) and must leave no trace: the user
// never chose that program.

// storageWriters are the data layer's built-ins that change stored files or
// how they are stored (the last two exist only in the browser).
var storageWriters = []string{"write_file", "write_json", "delete", "request_file_access", "set_storage_mode"}

// refuseStorageWrites replaces the data layer's storageWriters with
// built-ins that fail, for a preview run.
func (i *Interpreter) refuseStorageWrites() {
	for _, name := range storageWriters {
		if _, err := i.layerContext.GetLayerValue("data", name); err != nil {
			continue
		}
		name := name
		_ = i.layerContext.Define(name, func(args ...interface{}) (interface{}, error) {
			return nil, fmt.Errorf("%s is not run in a preview: it would change stored files", name)
		}, "data")
	}
}

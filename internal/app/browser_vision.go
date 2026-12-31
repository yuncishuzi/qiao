package app

// Reading the screen with a vision model (internal/browserhub vision.go), for
// when the tab's own text recognition cannot read Chinese. This edition has no
// model gateway in the shell, so the hub is told there is none.

import "qiao/internal/browserhub"

var visionReader = func() (browserhub.VisionClient, string, error) {
	return browserhub.VisionClient{}, "", browserhub.ErrNoVisionModel
}
